# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Admin & HRD Puskesmas (primary operators)**: mengelola master pegawai, perangkat mesin absensi ZKTeco ADMS, jadwal shift, hari libur, cuti, audit log presensi harian, rekap bulanan, laporan resmi (PDF/Excel), serta kalkulasi dan distribusi Jaspel (Jasa Pelayanan). Bekerja rutin di desktop (pengolahan data padat) dan mobile (monitoring & aksi cepat).
- **Pegawai Puskesmas (`USER` & akses mandiri)**: memantau status kehadiran hari ini, jadwal shift aktif, serta rekap kehadiran bulanan di perangkat mobile maupun desktop tanpa perlu meminta rekap ke HRD.

## Product Purpose

ADMS Absensi adalah aplikasi absensi dan perhitungan Jaspel single-tenant untuk satu instansi Puskesmas / fasilitas layanan kesehatan. Aplikasi ini menghubungkan mesin sidik jari/RFID ZKTeco (protokol ADMS `/iclock/*`) secara langsung ke pencatatan kehadiran, evaluasi shift otomatis, rekap harian, pelaporan resmi, dan kalkulasi Jaspel—menghilangkan proses tarik data dan olah spreadsheet manual yang rawan selisih.

## Positioning

Integrasi end-to-end khusus operasional Puskesmas: push real-time langsung dari terminal ZKTeco ADMS (termasuk penarikan data pegawai/log dan pemantauan heartbeat perangkat) yang terhubung ke penjadwalan shift bertanggal, rekap harian per pegawai, dan perhitungan poin/distribusi Jaspel dalam satu sistem on-premise tanpa biaya layanan eksternal.

## Operating Context

- **Lingkungan deployment**: single-tenant on-premise (LAN/HTTP lokal atau VPS HTTPS) dengan PostgreSQL, Redis/BullMQ worker, Socket.IO real-time, dan notifikasi Telegram operasional.
- **Ritual operasional**:
  - Harian: verifikasi scan masuk/pulang mesin ADMS, memantau perangkat online/offline, menangani koreksi absensi dan cuti.
  - Bulanan: audit rekap harian 1–31 per pegawai, ekspor laporan Excel/PDF, finalisasi dan penguncian periode Jaspel.
- **Bahasa**: Bahasa Indonesia penuh pada seluruh antarmuka, laporan, dan notifikasi.

## Capabilities and Constraints

- **Zona waktu wajib `Asia/Jakarta` (WIB)**: seluruh timestamp mesin ADMS, batas tanggal filter, pengelompokan rekap harian, evaluasi shift, dan jadwal cron wajib konsisten di WIB.
- **On-premise & akses lokal HTTP/LAN**: autentikasi berbasis cookie HttpOnly harus tetap berfungsi di jaringan lokal HTTP maupun di balik reverse proxy HTTPS.
- **Privasi akses mandiri pegawai**: halaman cek mandiri pegawai (berbasis pencarian/pemilihan nama + verifikasi ringan NIP/kode pegawai) hanya menampilkan status hari ini, jadwal shift, dan rekap bulanan; **dilarang** menampilkan nominal Jaspel maupun foto verifikasi pribadi.
- **Integritas & penguncian periode Jaspel**: setelah periode Jaspel dikunci/difinalisasi, penambahan log manual, penghapusan log, dan koreksi absensi pada periode tersebut wajib ditolak oleh server.
- **Role-Based Access Control (RBAC)**: pemisahan tegas antara `ADMIN` (termasuk pengguna, audit log, pengaturan), `HRD` (operasional pegawai, perangkat, shift, rekap, laporan, Jaspel), dan `USER` (self-service).
- **Sinkronisasi shift ↔ rekap harian**: perubahan shift maupun penempatan shift pegawai (`employee_shift_assignments`) harus selalu tercermin langsung pada evaluasi log dan rekap harian.
- **Keputusan terbuka**: tidak ada persyaratan multi-tenant atau multi-bahasa (i18n).

## Brand Commitments

- **Nama aplikasi**: **ADMS Absensi**.
- **Identitas instansi**: nama resmi instansi dan konfigurasi terkait diatur secara dinamis melalui menu **Pengaturan** di dalam aplikasi web (default: *Puskesmas & Layanan Kesehatan*), bukan di-hardcode.
- **Suara & bahasa**: Bahasa Indonesia yang lugas, operasional, dan presisi sesuai lingkungan layanan kesehatan.

## Evidence on Hand

- Kode produksi berjalan di monorepo ini: `apps/web` (Next.js App Router, REST API, `/iclock/*` ADMS, ekspor Excel & PDF), `apps/worker` (BullMQ, Socket.IO, Telegram bot/cron), `packages/database` (schema PostgreSQL Drizzle), `packages/shared-types`.
- **Tidak ada** aset logo instansi tetap, foto gedung/pegawai publik, testimoni pengguna, studi kasus, atau klaim sertifikasi eksternal di repositori—pekerjaan selanjutnya dilarang mengarang atau menyisipkan klaim/testimoni fiktif.

## Product Principles

1. **Satu sumber kebenaran dari mesin hingga Jaspel**: data scan ADMS, penugasan shift, cuti, hari libur, rekap harian, dan perhitungan Jaspel harus selalu konsisten dalam zona waktu WIB tanpa rekonsiliasi manual.
2. **Auditabilitas dan keamanan periode**: setiap mutasi data sensitif tercatat di audit log, dan periode Jaspel terkunci bersifat immutable.
3. **Privasi ketat pada permukaan publik/mandiri**: transparansi kehadiran pegawai tidak boleh membocorkan data finansial (Jaspel) atau foto pribadi.
4. **Siap operasional desktop & mobile tanpa ketergantungan cloud**: berjalan andal di jaringan lokal Puskesmas untuk admin maupun pegawai.

## Accessibility & Inclusion

- Seluruh antarmuka web harus memenuhi kontras baca minimal WCAG AA, dapat dioperasikan di layar desktop (1280–1920px) maupun ponsel tanpa horizontal scroll halaman, serta tetap jelas digunakan selama jam kerja operasional panjang.
