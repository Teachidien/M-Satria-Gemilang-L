import os
import io
import pytest
from fastapi.testclient import TestClient
from main import app, DB_FILE

client = TestClient(app)

# 1. UJI KONTRAK MINIMUM: Health Check
def test_01_health_check():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}

# 2. UJI KONTRAK MINIMUM: Validasi Input Kosong (HTTP 400)
def test_02_empty_report_validation():
    # Test spasi kosong
    response = client.post("/api/analyze", json={"report_text": "   "})
    assert response.status_code == 400
    assert "Laporan tidak boleh kosong" in response.json()["detail"]

    # Test string kosong
    response2 = client.post("/api/analyze", json={"report_text": ""})
    assert response2.status_code == 400

# 3. UJI KONTRAK MINIMUM: Payload Sukses (HTTP 200 & Format JSON Tepat)
def test_03_analyze_success_contract():
    sample_report = (
        "Project: CIT-30\n"
        "Pada hari ini teknisi telah menyelesaikan instalasi access point di lokasi pelanggan. "
        "Konfigurasi VLAN masih dalam proses pengerjaan. Pengujian koneksi jaringan belum dilakukan "
        "karena akses ke switch utama belum diberikan oleh tim terkait. Dokumentasi pekerjaan juga belum dibuat."
    )
    response = client.post("/api/analyze", json={"report_text": sample_report})
    assert response.status_code == 200
    data = response.json()

    # Periksa 5 kunci wajib sesuai soal
    assert "project" in data and data["project"] == "CIT-30"
    assert "completed" in data and isinstance(data["completed"], list)
    assert "in_progress" in data and isinstance(data["in_progress"], list)
    assert "pending" in data and isinstance(data["pending"], list)
    assert "blockers" in data and isinstance(data["blockers"], list)

    # Pastikan klasifikasinya sesuai
    assert len(data["completed"]) > 0
    assert len(data["blockers"]) > 0

# 4. UJI RELIABILITAS: Laporan Berbeda (Dinamis / Tidak Hardcoded)
def test_04_dynamic_report_parsing():
    custom_report = (
        "Project: PROJ-ALPHA\n"
        "Teknisi sudah selesai mengganti kabel fiber optik. Semua pengujian sukses."
    )
    response = client.post("/api/analyze", json={"report_text": custom_report})
    assert response.status_code == 200
    data = response.json()
    assert data["project"] == "PROJ-ALPHA"
    assert len(data["completed"]) > 0
    assert len(data["blockers"]) == 0

# 5. UJI FITUR TAMBAHAN: Database SQLite Permanen
def test_05_database_persistence():
    response = client.get("/api/reports")
    assert response.status_code == 200
    reports = response.json()
    assert isinstance(reports, list)
    assert len(reports) > 0
    # Cek bahwa laporan yang baru dianalisis tersimpan di database
    projects = [r["project"] for r in reports]
    assert "PROJ-ALPHA" in projects or "CIT-30" in projects

# 6. UJI FITUR TAMBAHAN: Upload & Ekstraksi PDF
def test_06_pdf_upload():
    # Buat PDF dummy di memori menggunakan pypdf
    from pypdf import PdfWriter
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    
    stream = io.BytesIO()
    writer.write(stream)
    stream.seek(0)

    # Validasi format file non-pdf ditolak (400)
    bad_file = {"file": ("test.txt", io.BytesIO(b"halo"), "text/plain")}
    bad_res = client.post("/api/upload-pdf", files=bad_file)
    assert bad_res.status_code == 400
