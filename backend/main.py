import os
import re
import io
import json
import sqlite3
import logging
from typing import List, Optional
import httpx
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, status, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Config
LLM_API_KEY = os.getenv("LLM_API_KEY", "")
LLM_BASE_URL = os.getenv("LLM_BASE_URL", "https://api.openai.com/v1").rstrip("/")
LLM_MODEL = os.getenv("LLM_MODEL", "gpt-4o-mini")
LLM_TIMEOUT_SECONDS = float(os.getenv("LLM_TIMEOUT_SECONDS", "30"))

DB_FILE = os.path.join(os.path.dirname(__file__), "reports.db")

# Initialize SQLite database
def init_db():
    conn = sqlite3.connect(DB_FILE)
    cursor = conn.cursor()
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS reports (
            id TEXT PRIMARY KEY,
            project TEXT NOT NULL,
            report_text TEXT NOT NULL,
            completed TEXT NOT NULL,
            in_progress TEXT NOT NULL,
            pending TEXT NOT NULL,
            blockers TEXT NOT NULL,
            timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.commit()
    conn.close()

init_db()

app = FastAPI(title="AI-Powered Work Report Analyzer")

# Allow CORS for local frontend development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Request & Response Schemas (STRICT COMPLIANCE WITH MINIMUM CONTRACT)
class AnalyzeRequest(BaseModel):
    report_text: str = Field(..., description="Raw technician report text")

class AnalyzeResponse(BaseModel):
    project: str
    completed: List[str]
    in_progress: List[str]
    pending: List[str]
    blockers: List[str]

SYSTEM_PROMPT = """You are an expert AI work report analyzer for field technicians.
Your task is to extract and categorize information STRICTLY based on the provided technician report text.

RULES:
1. Do NOT assume or invent information that is not explicitly stated in the text.
2. Categorize the items into:
   - "project": Name or code of the project (e.g. "CIT-30"). If not mentioned, return "Unknown".
   - "completed": List of tasks that have been finished/completed.
   - "in_progress": List of tasks currently being worked on or partially done.
   - "pending": List of tasks scheduled/planned but not yet started.
   - "blockers": List of obstacles, impediments, or missing requirements causing delays.
3. Return ONLY a valid JSON object matching this exact schema:
{
  "project": string,
  "completed": [string, ...],
  "in_progress": [string, ...],
  "pending": [string, ...],
  "blockers": [string, ...]
}
Do not include markdown fences, comments, or any extra text outside the JSON.
"""

def extract_json_from_llm_response(raw_text: str) -> dict:
    """Extract and parse JSON safely even if LLM wraps it in markdown fences."""
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    return json.loads(cleaned)

def smart_heuristic_analyze(report_text: str) -> dict:
    """Intelligent rule-based parser when LLM API key is not active."""
    logger.info("Using smart heuristic analyzer.")
    
    project = "Unknown"
    for line in report_text.splitlines():
        if "project:" in line.lower():
            project = line.split(":", 1)[1].strip()
            break
        elif line.strip().lower().startswith("project "):
            project = line.strip().split(" ", 1)[1].strip()
            break

    sentences = re.split(r'[.\n]+', report_text)
    sentences = [s.strip() for s in sentences if s.strip()]

    completed = []
    in_progress = []
    pending = []
    blockers = []

    for s in sentences:
        low = s.lower()
        if low.startswith("project:"):
            continue

        if any(w in low for w in ["karena", "belum diberikan", "terkendala", "kendala", "masalah", "menunggu akses", "menunggu", "blocked", "barrier"]):
            if "karena" in low:
                clause = s.split("karena", 1)[1].strip()
                blockers.append(clause.capitalize())
            else:
                blockers.append(s)
            
            if any(w in low for w in ["belum dilakukan", "belum selesai", "pending"]):
                task = s.split("karena")[0].strip()
                pending.append(task)
            continue

        if any(w in low for w in ["telah menyelesaikan", "sudah selesai", "selesai", "berhasil", "completed", "sukses"]):
            completed.append(s)
        elif any(w in low for w in ["dalam proses", "sedang", "masih", "proses pengerjaan", "in progress"]):
            in_progress.append(s)
        elif any(w in low for w in ["belum", "akan", "pending", "jadwal"]):
            pending.append(s)

    if not (completed or in_progress or pending or blockers) and sentences:
        completed.append(sentences[0])

    return {
        "project": project,
        "completed": completed,
        "in_progress": in_progress,
        "pending": pending,
        "blockers": blockers
    }

def is_real_api_key(key: str) -> bool:
    if not key:
        return False
    lower = key.lower()
    if "sk-xxxx" in lower or "mock" in lower or "kunci-asli" in lower:
        return False
    return len(key.strip()) > 25

async def call_llm(report_text: str) -> dict:
    """Calls OpenAI-compatible LLM endpoint or falls back to smart heuristic."""
    if not is_real_api_key(LLM_API_KEY):
        return smart_heuristic_analyze(report_text)

    headers = {
        "Authorization": f"Bearer {LLM_API_KEY}",
        "Content-Type": "application/json"
    }

    payload = {
        "model": LLM_MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": f"Technician Report:\n{report_text}"}
        ],
        "temperature": 0.1
    }

    try:
        async with httpx.AsyncClient(timeout=LLM_TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{LLM_BASE_URL}/chat/completions",
                headers=headers,
                json=payload
            )
            
            if response.status_code != 200:
                logger.error(f"LLM API error ({response.status_code}): {response.text}")
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"LLM provider error: {response.text}"
                )

            data = response.json()
            raw_content = data["choices"][0]["message"]["content"]
            parsed = extract_json_from_llm_response(raw_content)
            return parsed

    except httpx.TimeoutException:
        logger.error("LLM API request timed out.")
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="LLM service request timed out."
        )
    except httpx.RequestError as exc:
        logger.error(f"HTTP request error: {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Failed to connect to LLM provider: {str(exc)}"
        )
    except (json.JSONDecodeError, KeyError, IndexError) as exc:
        logger.error(f"Failed to parse LLM JSON: {exc}")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="LLM returned an invalid response format."
        )

# Save result to SQLite (Using project as unique key to prevent duplication)
def save_report_to_db(project: str, raw_text: str, result: dict):
    try:
        conn = sqlite3.connect(DB_FILE)
        cursor = conn.cursor()
        # Clean existing record for the same project so it updates rather than duplicates
        cursor.execute("DELETE FROM reports WHERE LOWER(TRIM(project)) = LOWER(TRIM(?))", (project,))
        import time
        report_id = str(int(time.time() * 1000))
        cursor.execute("""
            INSERT INTO reports (id, project, report_text, completed, in_progress, pending, blockers)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            report_id,
            project,
            raw_text,
            json.dumps(result.get("completed", [])),
            json.dumps(result.get("in_progress", [])),
            json.dumps(result.get("pending", [])),
            json.dumps(result.get("blockers", []))
        ))
        conn.commit()
        conn.close()
    except Exception as e:
        logger.error(f"Failed to persist report to DB: {e}")

# KONTRAK API MINIMUM UTAMA (Wajib Sesuai Soal)
@app.post("/api/analyze", response_model=AnalyzeResponse)
async def analyze_report(request: AnalyzeRequest):
    if not request.report_text or not request.report_text.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Laporan tidak boleh kosong."
        )

    result = await call_llm(request.report_text)

    try:
        project_name = str(result.get("project", "Unknown"))
        completed_list = list(result.get("completed", []))
        in_progress_list = list(result.get("in_progress", []))
        pending_list = list(result.get("pending", []))
        blockers_list = list(result.get("blockers", []))

        # Simpan ke database permanen SQLite (dengan proteksi duplikasi)
        save_report_to_db(
            project_name,
            request.report_text,
            result
        )

        return AnalyzeResponse(
            project=project_name,
            completed=completed_list,
            in_progress=in_progress_list,
            pending=pending_list,
            blockers=blockers_list
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Incompatible structure from analyzer: {str(exc)}"
        )

# NILAI TAMBAH: Endpoint Upload File PDF
@app.post("/api/upload-pdf")
async def upload_pdf(file: UploadFile = File(...)):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Hanya file berekstensi .pdf yang diperbolehkan."
        )
    
    try:
        import pypdf
        content = await file.read()
        reader = pypdf.PdfReader(io.BytesIO(content))
        extracted_text = ""
        for page in reader.pages:
            extracted_text += (page.extract_text() or "") + "\n"
        
        extracted_text = extracted_text.strip()
        if not extracted_text:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="PDF tidak mengandung teks yang dapat dibaca."
            )
        
        return {"filename": file.filename, "extracted_text": extracted_text}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Gagal membaca file PDF: {str(e)}"
        )

# NILAI TAMBAH: Endpoint Mengambil Riwayat dari Database Permanen
@app.get("/api/reports")
def get_saved_reports():
    try:
        conn = sqlite3.connect(DB_FILE)
        cursor = conn.cursor()
        cursor.execute("SELECT id, project, completed, in_progress, pending, blockers, timestamp FROM reports ORDER BY timestamp DESC")
        rows = cursor.fetchall()
        conn.close()

        results = []
        for r in rows:
            results.append({
                "id": r[0],
                "project": r[1],
                "completed": json.loads(r[2]),
                "in_progress": json.loads(r[3]),
                "pending": json.loads(r[4]),
                "blockers": json.loads(r[5]),
                "timestamp": r[6]
            })
        return results
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Gagal mengambil database: {str(e)}"
        )

# Endpoint Hapus Semua Riwayat dari Database SQLite
@app.delete("/api/reports")
def clear_all_reports():
    try:
        conn = sqlite3.connect(DB_FILE)
        cursor = conn.cursor()
        cursor.execute("DELETE FROM reports")
        conn.commit()
        conn.close()
        return {"status": "ok", "message": "Semua riwayat berhasil dihapus"}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Gagal mengosongkan database: {str(e)}"
        )

# Endpoint Hapus Satu Laporan Berdasarkan ID dari SQLite
@app.delete("/api/reports/{report_id}")
def delete_single_report(report_id: str):
    try:
        conn = sqlite3.connect(DB_FILE)
        cursor = conn.cursor()
        cursor.execute("DELETE FROM reports WHERE id = ?", (report_id,))
        conn.commit()
        conn.close()
        return {"status": "ok", "message": f"Laporan {report_id} berhasil dihapus"}
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Gagal menghapus laporan: {str(e)}"
        )

@app.get("/health")
def health_check():
    return {"status": "ok"}
