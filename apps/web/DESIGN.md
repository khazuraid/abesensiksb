# ADMS Absensi — Design Contract (Clinical-Swiss)

Kontrak desain tunggal untuk antarmuka `apps/web` dan ekspor PDF (`apps/web/lib/pdf-design.ts`). Seluruh token CSS, komponen UI, dan halaman wajib mengacu pada dokumen ini.

## 1. Visual Character & Target Users
- **Karakter**: *Clean Utilitarian / Clinical-Swiss* — tenang, presisi, minim dekorasi, fokus keterbacaan data operasional harian.
- **Target & Perangkat**: Desktop dan Mobile setara.
  - **Admin / HRD**: operasional padat di desktop (1280–1920px) + monitoring & aksi cepat di mobile.
  - **Pegawai (`USER` & publik terverifikasi)**: cek kehadiran mandiri di mobile maupun desktop.
- **Identitas**: Nama tampilan **"ADMS Absensi"**, sublabel nama instansi dinamis dari pengaturan (default: *Puskesmas & Layanan Kesehatan*), logomark geometris sederhana Cobalt Blue.

## 2. Color System (Light-First, Token-Ready for Dark)
Prioritas **Light Mode** dengan seluruh warna lewat CSS custom properties agar siap diperluas ke Dark Mode tanpa ubah komponen.

### Neutrals — Cool Slate
- Canvas: `#F8FAFC`
- Surface / Card / Table: `#FFFFFF`
- Surface Subtle / Table Header / Hover: `#F1F5F9`
- Ink Primary: `#0F172A`
- Ink Muted: `#475569`
- Ink Subtle / Placeholder: `#64748B`
- Border Hairline: `#E2E8F0`
- Border Strong (control/input): `#CBD5E1`

### Primary Accent — Precision Cobalt Blue
- Primary: `#1D4ED8`
- Primary Hover: `#1E40AF`
- Primary Subtle (active state / tint): `#EFF6FF`
- Focus Ring: `rgba(29, 78, 216, 0.20)`

### Semantic Status (Data Only)
Gunakan **dot indikator + soft-tinted pill saturasi rendah** dengan teks gelap kontras (WCAG AA). Warna solid hanya untuk alert kritis atau error destruktif.
- Hadir / Online / Approved: text `#15803D`, dot `#16A34A`, bg `#F0FDF4`, border `#BBF7D0`
- Terlambat / Warning / Pending: text `#B45309`, dot `#D97706`, bg `#FFFBEB`, border `#FDE68A`
- Alpa / Offline / Rejected / Danger: text `#B91C1C`, dot `#DC2626`, bg `#FEF2F2`, border `#FECACA`
- Cuti / Izin / Info: text `#1D4ED8`, dot `#2563EB`, bg `#EFF6FF`, border `#BFDBFE`
- Netral / Draft / Libur: text `#475569`, dot `#94A3B8`, bg `#F1F5F9`, border `#E2E8F0`

### PDF Export Alignment
- Selaraskan `apps/web/lib/pdf-design.ts` ke **Cool Slate + Precision Cobalt Blue** (`primary: [29, 78, 216]`, `primaryDark: [30, 64, 175]`, `dark: [15, 23, 42]`, `lightBg: [248, 250, 252]`, dan status semantik setara).

## 3. Typography & Numeric Discipline
- **UI/Body**: `Inter`, fallback `-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`.
- **Monospace**: `JetBrains Mono`, fallback `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` — wajib untuk jam/timestamp, durasi, NIP/PIN, kode shift, dan SN perangkat.
- **Tabular Figures**: `font-variant-numeric: tabular-nums` wajib pada semua angka, KPI, tabel, tanggal 1–31, dan nominal Jaspel.
- **Skala**:
  - Page title: `20px–22px`, weight `600`, tracking `-0.02em`
  - Section title: `15px–16px`, weight `600`, tracking `-0.01em`
  - Body: `14px` (input mobile wajib `16px` untuk mencegah auto-zoom iOS)
  - Table cell desktop: `13px`, line-height `1.4`
  - Label / metadata / badge: `12px`, weight `500`

## 4. Geometry, Elevation & Density
- **Border Radius — Crisp Swiss** *(lepas rule global `border-radius: 0` di `globals.css`)*:
  - Kontrol, tombol, input, badge, tag: `6px`
  - Kartu, panel, kontainer tabel: `8px`
  - Modal, slide-over drawer, bottom sheet, dropdown/popover: `10px`
  - Status dot & switch: `9999px`
- **Permukaan & Elevasi**:
  - Layout utama (kartu, sidebar, topbar, tabel): **flat + border hairline `1px solid #E2E8F0`**, tanpa drop-shadow.
  - Overlay melayang (dropdown, popover, tooltip, modal, drawer, bottom sheet, sticky bar): border `1px` + shadow halus (`0 4px 16px rgba(15, 23, 42, 0.08)`).
- **Kepadatan (Balanced & Adaptif Layar)**:
  - Chrome (sidebar, topbar, header, form): lega (grid `4px`, gutter mobile `16px`, desktop `24–28px`, max-width `1400px`).
  - Data (tabel operasional, rekap harian, distribusi Jaspel): compact agar banyak baris/kolom terbaca sekaligus.
  - Target sentuh minimum mobile: `44×44px`.

## 5. Route Architecture & Adaptive Shell
- `/` — **Landing Page publik** (ringkas, utilitarian).
- `/cek` — **Cek Kehadiran Mandiri** (akses berbasis nama + verifikasi 4 digit terakhir NIP/kode pegawai).
- `/login` — **Login** (desktop split bersih: panel kiri Cool Slate identitas + link ke `/`, panel kanan form putih; mobile form ringkas).
- `/dashboard` — **Dashboard Admin/HRD** *(berpindah dari `/`)*.
- Route operasional existing tetap: `/employees`, `/logs`, `/devices`, `/shifts`, `/leaves`, `/holidays`, `/reports`, `/daily-recap`, `/jaspel`, `/users`, `/audit-logs`, `/settings`, `/profile`.

### Navigasi Admin / HRD
- **Desktop**: Sidebar kiri ramping collapsible (`240px` / `64px`) + topbar tipis. Pertahankan 4 grup:
  1. **Operasional**: Ringkasan (`/dashboard`), Pegawai (`/employees`), Log Absensi (`/logs`), Perangkat (`/devices`)
  2. **Perencanaan**: Shift (`/shifts`), Cuti (`/leaves`), Hari Libur (`/holidays`)
  3. **Pelaporan**: Laporan (`/reports`), Rekap Harian (`/daily-recap`), Jasa Pelayanan (`/jaspel`)
  4. **Administrasi** *(khusus `ADMIN`)*: Pengguna (`/users`), Audit Log (`/audit-logs`), Pengaturan (`/settings`)
  - Footer akun: Profil (`/profile`) & Keluar.
- **Mobile**: Bottom Navigation Bar 4 tab utama (**Ringkasan, Log, Rekap Harian, Perangkat**) + tombol **Lainnya** (membuka drawer menu lengkap).

### Navigasi Role `USER` (Login)
- Minimalis: **Kehadiran Saya** + **Profil** (2 tab di mobile, navigasi ringkas di desktop tanpa menu admin).

## 6. Interaction, Forms & Motion
- **Form Tambah/Edit & Detail**: **Slide-over drawer** (desktop) agar konteks tabel tetap terlihat, **bottom sheet** (mobile).
- **Konfirmasi Destruktif / Aksi Singkat**: **Modal dialog** terpusat (focus trap & Escape wajib).
- **Tabel Responsif**: Di mobile berubah menjadi **card list ringkas**; pengecualian grid kalender/matriks memakai **kolom nama sticky + horizontal scroll**.
- **Motion**: Fungsional cepat `150–200ms` (`ease-out`), `opacity` dan `transform` saja, tanpa bounce. Hormati `prefers-reduced-motion`.
- **States**: Skeleton sesuai bentuk konten; empty state beri langkah lanjut; error jelaskan sebab + retry; toast tenang via `sonner`.

## 7. Key Screen Blueprints
- **Landing Page (`/`)**: Topbar minimal (logomark + **ADMS Absensi** + tombol **"Masuk Admin/HRD"**), area utama terpusat berisi jam/tanggal WIB live (`JetBrains Mono`) + **kotak pencarian nama pegawai**, dan strip footer status operasional sistem tanpa PII.
- **Cek Mandiri (`/cek`)**: Dropdown nama hanya menampilkan **Nama + Unit/Bagian** (tanpa NIP/PIN) → verifikasi **4 digit terakhir NIP/kode pegawai** (endpoint publik wajib rate-limited) → tampilkan **status hadir hari ini, jadwal shift aktif, dan rekap kalender bulanan** + filter bulan + tombol **"Ganti Pegawai"** (tanpa nominal Jaspel & foto pribadi).
- **Dashboard (`/dashboard`)**: 1 layar operasional ringkas — 4 KPI utama (**Hadir, Terlambat, Alpa/Belum Absen, Perangkat Online**), 1 grafik tren kehadiran bersih (Cobalt + Slate), dan panel **Log Terbaru + Perlu Perhatian** (perangkat offline, cuti/koreksi pending).
- **Rekap Harian (`/daily-recap`)**: Desktop tampil utuh tanggal `1–31` tanpa scroll horizontal, sel kompak ber-kode (`H`/`T`/`A`/`C`/`L`) dengan tint lembut, klik sel buka drawer koreksi; mobile sticky kolom nama + horizontal scroll.
- **Jaspel (`/jaspel`)**: Header ringkasan dana + stepper status (`Draft → Reviewed → Final → Locked`) + tabel `tabular-nums` rata kanan dengan kolom **Nama** sticky kiri & **Total** sticky kanan.
- **Perangkat (`/devices`) & Log (`/logs`)**: Dot live online/offline (`< 3 menit` heartbeat) + timestamp monospace, panel antrean command terpisah jelas, foto tangkapan log dibuka di drawer/lightbox ringan.

## 8. Voice, Copy & Guardrails
- Bahasa Indonesia lugas & operasional: *Pegawai, Log Absensi, Perangkat, Shift, Cuti, Hari Libur, Laporan, Rekap Harian, Jasa Pelayanan*. Pesan sukses tenang tanpa tanda seru.
- **Dilarang**:
  - Hardcode warna di luar token (`globals.css` / `pdf-design.ts`).
  - Gradient dekoratif, glassmorphism, glow, shadow tebal pada kartu, atau badge solid mencolok di tabel padat.
  - Teks penting `<12px` atau input mobile `<16px`.
  - Merusak kontrak API/logika bisnis existing (endpoint publik `/` & `/cek` wajib terpisah, rate-limited, tanpa bocor PII).
  - Mengandalkan warna saja atau hover saja sebagai satu-satunya indikator status/aksi.
