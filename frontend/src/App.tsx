import { useState, useEffect, useRef } from 'react';

interface AnalysisResult {
  id: string;
  timestamp: string;
  project: string;
  completed: string[];
  in_progress: string[];
  pending: string[];
  blockers: string[];
}

const STORAGE_KEY = 'WORK_REPORT_ANALYZER_HISTORY';

const SAMPLE_TEXT = `Project: CIT-30
Pada hari ini teknisi telah menyelesaikan instalasi access point di lokasi pelanggan. Konfigurasi VLAN masih dalam proses pengerjaan. Pengujian koneksi jaringan belum dilakukan karena akses ke switch utama belum diberikan oleh tim terkait. Dokumentasi pekerjaan juga belum dibuat.`;

export default function App() {
  const [reportText, setReportText] = useState('');
  const [loading, setLoading] = useState(false);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<AnalysisResult[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Ambil riwayat dari database permanen SQLite saat pertama dimuat
  useEffect(() => {
    fetch('http://localhost:8000/api/reports')
      .then((res) => (res.ok ? res.json() : []))
      .then((data: AnalysisResult[]) => {
        if (data && data.length > 0) {
          setHistory(data);
        }
      })
      .catch(() => {
        // Fallback ke localStorage jika backend belum terhubung
      });
  }, []);

  // Simpan ke localStorage juga sebagai backup
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
    } catch (e) {
      console.error('Gagal menyimpan ke localStorage:', e);
    }
  }, [history]);

  const handleAnalyze = async () => {
    if (!reportText.trim()) {
      setError('Laporan tidak boleh kosong.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await fetch('http://localhost:8000/api/analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ report_text: reportText }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || `Error (${response.status}): Gagal menganalisis laporan.`);
      }

      const incomingProject = (data.project || 'Unknown').trim();

      const isDuplicate = history.some(
        (item) => item.project.trim().toLowerCase() === incomingProject.toLowerCase()
      );

      if (isDuplicate && incomingProject.toLowerCase() !== 'unknown') {
        setError(`Laporan untuk proyek "${incomingProject}" sudah pernah dianalisis sebelumnya.`);
        setLoading(false);
        return;
      }

      const newResult: AnalysisResult = {
        ...data,
        project: incomingProject,
        id: Date.now().toString(),
        timestamp: 'Dianalisis baru saja',
      };

      setHistory((prev) => [newResult, ...prev]);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Terjadi kesalahan yang tidak terduga.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handlePdfUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setError('Hanya file .pdf yang didukung.');
      return;
    }

    setUploadingPdf(true);
    setError(null);

    const formData = new FormData();
    formData.append('file', file);

    try {
      const response = await fetch('http://localhost:8000/api/upload-pdf', {
        method: 'POST',
        body: formData,
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.detail || 'Gagal mengekstrak teks dari PDF.');
      }

      setReportText(data.extracted_text);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setError(err.message);
      } else {
        setError('Gagal mengunggah file PDF.');
      }
    } finally {
      setUploadingPdf(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleLoadSample = () => {
    setReportText(SAMPLE_TEXT);
    setError(null);
  };

  const handleClear = () => {
    setReportText('');
    setError(null);
  };

  const handleClearHistory = async () => {
    if (window.confirm('Apakah Anda yakin ingin menghapus seluruh riwayat analisis?')) {
      setHistory([]);
      localStorage.removeItem(STORAGE_KEY);
      setError(null);
      try {
        await fetch('http://localhost:8000/api/reports', { method: 'DELETE' });
      } catch (err) {
        console.error('Gagal menghapus database di backend:', err);
      }
    }
  };

  const handleDeleteItem = async (id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
    try {
      await fetch(`http://localhost:8000/api/reports/${id}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Gagal menghapus item dari backend:', err);
    }
  };

  const handleCopySummary = (result: AnalysisResult) => {
    const summary = `Proyek: ${result.project}
Selesai: ${result.completed.join(', ') || '-'}
Sedang Dikerjakan: ${result.in_progress.join(', ') || '-'}
Belum Dikerjakan: ${result.pending.join(', ') || '-'}
Kendala: ${result.blockers.join(', ') || '-'}`;

    navigator.clipboard.writeText(summary);
    setCopiedId(result.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleDownloadMarkdown = (result: AnalysisResult) => {
    const md = `# Proyek: ${result.project}
*Waktu Analisis: ${result.timestamp}*

## Selesai
${result.completed.map((i) => `- [x] ${i}`).join('\n') || '_Tidak ada_'}

## Sedang Dikerjakan
${result.in_progress.map((i) => `- [/] ${i}`).join('\n') || '_Tidak ada_'}

## Belum Dikerjakan
${result.pending.map((i) => `- [ ] ${i}`).join('\n') || '_Tidak ada_'}

## Kendala
${result.blockers.map((i) => `- [!] ${i}`).join('\n') || '_Tidak ada_'}`;

    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${result.project.replace(/[^a-zA-Z0-9_-]/g, '_')}_ringkasan.md`;
    a.click();
  };

  return (
    <div style={{ minHeight: '100vh', backgroundColor: '#f8fafc', color: '#0f172a', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}>
      {/* Top Navbar */}
      <nav style={{ height: '60px', backgroundColor: '#ffffff', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 32px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600, fontSize: '15px' }}>
          <div style={{ width: '24px', height: '24px', borderRadius: '6px', backgroundColor: '#0f172a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px' }}>
            ✦
          </div>
          <span>Penganalisis Laporan Kerja</span>
        </div>

        <div style={{ display: 'flex', gap: '28px', fontSize: '14px', fontWeight: 500 }}>
          <span style={{ color: '#0f172a', borderBottom: '2px solid #0f172a', paddingBottom: '18px', cursor: 'pointer' }}>Analisis</span>
          <span style={{ color: '#64748b', cursor: 'pointer' }}>Arsip</span>
          <span style={{ color: '#64748b', cursor: 'pointer' }}>Pengaturan</span>
        </div>

        <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#0f172a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px' }}>
          👤
        </div>
      </nav>

      {/* Main Container */}
      <main style={{ maxWidth: '820px', margin: '0 auto', padding: '40px 20px 80px' }}>
        {/* Title */}
        <h1 style={{ fontSize: '30px', fontWeight: 800, margin: '0 0 24px 0', letterSpacing: '-0.02em', color: '#0f172a' }}>
          Penganalisis Laporan Kerja Teknisi
        </h1>

        {/* Input Card */}
        <div style={{ backgroundColor: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.04)', overflow: 'hidden', marginBottom: '32px' }}>
          <div style={{ padding: '16px 20px 8px', borderBottom: '1px solid #f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', fontWeight: 600, color: '#334155' }}>
              <span>📄</span>
              <span>Laporan Pekerjaan Teknisi (Teks Mentah)</span>
            </div>
            {/* Fitur Nilai Tambah: Upload PDF */}
            <div>
              <input
                type="file"
                ref={fileInputRef}
                onChange={handlePdfUpload}
                accept=".pdf"
                style={{ display: 'none' }}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingPdf || loading}
                style={{
                  background: '#f1f5f9',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '12px',
                  fontWeight: 500,
                  color: '#334155',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <span>📎</span>
                <span>{uploadingPdf ? 'Mengekstrak PDF...' : 'Unggah File PDF'}</span>
              </button>
            </div>
          </div>

          <textarea
            value={reportText}
            onChange={(e) => setReportText(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                handleAnalyze();
              }
            }}
            placeholder="Tuliskan, tempel laporan teknisi lapangan di sini, atau unggah file PDF..."
            rows={6}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '16px 20px',
              border: 'none',
              outline: 'none',
              fontSize: '14px',
              lineHeight: 1.6,
              color: '#1e293b',
              resize: 'vertical',
              fontFamily: 'inherit',
            }}
          />

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 20px', backgroundColor: '#fcfdfe', borderTop: '1px solid #f1f5f9' }}>
            <div style={{ display: 'flex', gap: '16px' }}>
              <button
                type="button"
                onClick={handleLoadSample}
                disabled={loading}
                style={{ background: 'none', border: 'none', color: '#334155', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 500 }}
              >
                <span>📋</span> Muat Contoh Laporan
              </button>
              <button
                type="button"
                onClick={handleClear}
                disabled={loading || !reportText}
                style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: reportText ? 'pointer' : 'default', fontSize: '13px', fontWeight: 500 }}
              >
                Bersihkan
              </button>
            </div>

            <button
              type="button"
              onClick={handleAnalyze}
              disabled={loading}
              style={{
                backgroundColor: loading ? '#334155' : '#0f172a',
                color: '#ffffff',
                border: 'none',
                padding: '9px 18px',
                borderRadius: '9999px',
                fontSize: '13px',
                fontWeight: 600,
                cursor: loading ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                boxShadow: '0 2px 4px rgba(15, 23, 42, 0.15)',
              }}
            >
              <span>✦</span>
              <span>{loading ? 'Menganalisis...' : 'Analisis Laporan'}</span>
            </button>
          </div>
        </div>

        {/* Error / Duplication Notification */}
        {error && (
          <div style={{ backgroundColor: '#fff1f2', border: '1px solid #fecdd3', color: '#be123c', padding: '12px 18px', borderRadius: '12px', fontSize: '14px', marginBottom: '24px' }}>
            <strong>Peringatan:</strong> {error}
          </div>
        )}

        {/* Results List */}
        {history.length > 0 && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', padding: '0 4px' }}>
              <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0, color: '#1e293b' }}>
                Riwayat Analisis Tersimpan ({history.length} Proyek)
              </h2>
              <button
                type="button"
                onClick={handleClearHistory}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#dc2626',
                  fontSize: '12px',
                  fontWeight: 500,
                  cursor: 'pointer',
                  textDecoration: 'underline'
                }}
              >
                Hapus Semua Riwayat
              </button>
            </div>

            {history.map((result, idx) => (
              <div key={result.id} style={{ marginBottom: '40px' }}>
                {/* Project status bar */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', padding: '0 4px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '4px 12px', borderRadius: '16px', fontSize: '13px', fontWeight: 600 }}>
                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#2563eb' }}></span>
                      Proyek: {result.project}
                    </span>
                    <span style={{ fontSize: '12px', color: '#64748b' }}>
                      🕒 {result.timestamp}
                    </span>
                    {idx === 0 && (
                      <span style={{ fontSize: '11px', fontWeight: 600, color: '#059669', backgroundColor: '#d1fae5', padding: '2px 8px', borderRadius: '10px' }}>
                        Terbaru
                      </span>
                    )}
                  </div>

                  <div style={{ display: 'flex', gap: '16px', alignItems: 'center' }}>
                    <button
                      type="button"
                      onClick={() => handleCopySummary(result)}
                      style={{ background: 'none', border: 'none', color: '#475569', cursor: 'pointer', fontSize: '12px', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                      <span>📋</span> {copiedId === result.id ? 'Tersalin!' : 'Salin Ringkasan'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadMarkdown(result)}
                      style={{ background: 'none', border: 'none', color: '#475569', cursor: 'pointer', fontSize: '12px', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '4px' }}
                    >
                      <span>📥</span> Unduh Markdown
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteItem(result.id)}
                      title="Hapus laporan ini"
                      style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '12px', fontWeight: 500 }}
                    >
                      ✕ Hapus
                    </button>
                  </div>
                </div>

                {/* 4 Cards Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                  {/* Selesai (Completed) */}
                  <div style={{ backgroundColor: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0', padding: '20px', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#ecfdf5', color: '#047857', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#10b981' }}></span>
                        Selesai
                      </div>
                      <span style={{ fontSize: '12px', color: '#94a3b8' }}>{result.completed.length} item</span>
                    </div>
                    {result.completed.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>Tidak ada pekerjaan yang dilaporkan selesai</p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {result.completed.map((item, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', fontSize: '13.5px', color: '#1e293b', lineHeight: 1.4 }}>
                            <span style={{ color: '#10b981', fontSize: '14px', flexShrink: 0 }}>✓</span>
                            <span>{item}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Sedang Dikerjakan (In Progress) */}
                  <div style={{ backgroundColor: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0', padding: '20px', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#eff6ff', color: '#1d4ed8', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#3b82f6' }}></span>
                        Sedang Dikerjakan
                      </div>
                      <span style={{ fontSize: '12px', color: '#94a3b8' }}>{result.in_progress.length} item</span>
                    </div>
                    {result.in_progress.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>Tidak ada pekerjaan yang sedang dikerjakan</p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {result.in_progress.map((item, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', fontSize: '13.5px', color: '#1e293b', lineHeight: 1.4 }}>
                            <span style={{ color: '#3b82f6', fontSize: '14px', flexShrink: 0 }}>⏳</span>
                            <span>{item}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Belum Dikerjakan (Pending) */}
                  <div style={{ backgroundColor: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0', padding: '20px', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#f8fafc', color: '#475569', border: '1px solid #e2e8f0', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#94a3b8' }}></span>
                        Belum Dikerjakan
                      </div>
                      <span style={{ fontSize: '12px', color: '#94a3b8' }}>{result.pending.length} item</span>
                    </div>
                    {result.pending.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>Tidak ada pekerjaan yang tertunda/belum dimulai</p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {result.pending.map((item, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', fontSize: '13.5px', color: '#1e293b', lineHeight: 1.4 }}>
                            <span style={{ color: '#64748b', fontSize: '14px', flexShrink: 0 }}>○</span>
                            <span>{item}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Kendala (Blockers) */}
                  <div style={{ backgroundColor: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0', padding: '20px', boxShadow: '0 1px 3px rgba(0,0,0,0.02)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', backgroundColor: '#fff1f2', color: '#be123c', padding: '3px 10px', borderRadius: '12px', fontSize: '12px', fontWeight: 600 }}>
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: '#f43f5e' }}></span>
                        Kendala (Blockers)
                      </div>
                      <span style={{ fontSize: '12px', color: result.blockers.length > 0 ? '#e11d48' : '#94a3b8', fontWeight: result.blockers.length > 0 ? 600 : 400 }}>
                        {result.blockers.length > 0 ? `Kritis (${result.blockers.length})` : '0 item'}
                      </span>
                    </div>
                    {result.blockers.length === 0 ? (
                      <p style={{ margin: 0, fontSize: '13px', color: '#94a3b8', fontStyle: 'italic' }}>Tidak ada kendala yang dilaporkan</p>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {result.blockers.map((item, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '10px', fontSize: '13.5px', color: '#991b1b', lineHeight: 1.4 }}>
                            <span style={{ color: '#e11d48', fontSize: '14px', flexShrink: 0 }}>⚠</span>
                            <span>{item}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* JSON Collapsible Payload */}
                <details style={{ backgroundColor: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden' }}>
                  <summary style={{ padding: '12px 18px', fontSize: '12px', fontWeight: 600, color: '#475569', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', userSelect: 'none' }}>
                    <span>{'{ }'} Struktur Data JSON Respons</span>
                    <span style={{ fontSize: '11px', color: '#94a3b8' }}>▾</span>
                  </summary>
                  <pre style={{ margin: 0, padding: '14px 18px', backgroundColor: '#0f172a', color: '#f8fafc', fontSize: '12px', lineHeight: 1.5, overflowX: 'auto' }}>
                    {JSON.stringify(result, null, 2)}
                  </pre>
                </details>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer style={{ maxWidth: '820px', margin: '0 auto', padding: '20px 20px 40px', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: '#94a3b8' }}>
        <span>Penganalisis Laporan Kerja AI • Sistem Operasional Lapangan</span>
        <div style={{ display: 'flex', gap: '16px' }}>
          <span>Versi 1.0</span>
        </div>
      </footer>
    </div>
  );
}
