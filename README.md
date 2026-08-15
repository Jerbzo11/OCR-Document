# DocManager

Multi-user web document manager built with **FastAPI**, **Jinja2**, **SQLite**, and **PaddleOCR**.

Upload images, PDFs, Word (`.docx`), Excel (`.xlsx`), PowerPoint (`.pptx`), text, and video (storage only). The app extracts searchable text per user (native extraction when available, PaddleOCR for images and scanned PDFs), then lets you organize, preview, favorite, share, and search your files — including a mobile-friendly Android layout.

---

## Table of contents

1. [Features](#features)
2. [System requirements](#system-requirements)
3. [Packages](#packages)
4. [Database](#database)
5. [Environment variables](#environment-variables)
6. [HTTP routes / APIs](#http-routes--apis)
7. [Installation](#installation)
8. [How to run](#how-to-run)
9. [How the system works](#how-the-system-works)
10. [Supported files](#supported-files)
11. [Project layout](#project-layout)
12. [Notes — advantages & limitations](#notes--advantages--limitations)

---

## Features

- Register / login / logout with signed HTTP-only session cookies
- Per-user library: upload, folders, list/grid, download, Trash (soft-delete / restore / purge)
- Text extraction pipeline: `pending` → `processing` → `ready` / `failed`
- English OCR via PaddleOCR 3.x (CPU, mobile models)
- Search by filename or extracted page content; suggestions; **folder-scoped search** inside a folder
- Type filter (Word, PDF, Excel, images, PowerPoint, video, text)
- Pagination: 12 items per page, with page numbers when there are more than 12
- Favorites, Recent (opened files), Shared with me
- Share documents with other users + comments + unread notifications
- Light/dark theme
- Image/PDF scan preview with Download and Scan actions
- Desktop Microsoft Office edit + autosave for Word / Excel / PowerPoint (Windows)
- DOCX and PPTX **View as PDF** (Office export, cached; request timeout so the UI does not hang)
- In-app PDF editor (does not open Word)
- Video upload for **storage only** (in-app player; search by **filename only**, no OCR)
- Responsive UI with mobile top bar, drawer sidebar, and bottom navigation

---

## System requirements

| Item | Requirement |
|------|-------------|
| OS | Windows 10/11, macOS, or Linux |
| Python | **3.10+** (3.11/3.12 recommended) |
| RAM | **8 GB+** recommended (PaddleOCR models use noticeable memory) |
| Disk | ~2–4 GB free for venv, PaddleOCR models, and uploads |
| CPU | Multi-core preferred; OCR is CPU-bound by default |
| Network | Needed on first run to download OCR models |
| Browser | Modern Chrome / Edge / Firefox / Safari (mobile or desktop) |
| Optional | Git (to clone), ngrok or similar (to expose locally for Android testing) |

No separate database server is required for the default SQLite setup.

---

## Packages

Install from `requirements.txt` after PaddlePaddle (see [Installation](#installation)).

| Package | Role |
|---------|------|
| `fastapi` | Web framework & API routes |
| `uvicorn[standard]` | ASGI server |
| `jinja2` | HTML templates |
| `python-multipart` | File uploads / form data |
| `sqlalchemy` | ORM / database access |
| `passlib[bcrypt]`, `bcrypt` | Password hashing |
| `itsdangerous` | Signed session cookies |
| `aiofiles` | Async file helpers |
| `pydantic-settings`, `python-dotenv` | Config / `.env` loading |
| `pymupdf` | PDF read/render |
| `python-docx` | Word text extraction |
| `openpyxl` | Excel text extraction |
| `python-pptx` | PowerPoint text extraction |
| `pillow` | Image handling / resize before OCR |
| `paddleocr` | OCR engine |
| `paddlepaddle` | Deep-learning backend for PaddleOCR (**install separately**, CPU build) |
| `pywin32` | Windows COM for Word / Excel / PowerPoint preview and desktop edit (optional elsewhere) |

---

## Database

| Item | Default |
|------|---------|
| Engine | **SQLite** |
| File | `docmanager.db` (project root) |
| ORM | SQLAlchemy |
| Init | Automatic on app startup (`init_db`) including light column migrations |

Main entities (conceptually):

- **Users** — accounts
- **Documents** — uploaded files + OCR status
- **Document pages** — extracted text per page
- **Folders** — user folders / nesting
- **Favorites** — starred documents
- **Document opens** — recent activity
- **Shares / comments** — collaboration
- **Share read state** — notification dots

Optional override:

```env
DATABASE_URL=sqlite:///./docmanager.db
```

You can point `DATABASE_URL` at another SQLAlchemy URL later (e.g. PostgreSQL), but the project is developed and tested primarily with SQLite.

Uploads are stored on disk under `uploads/` (not in the database).

---

## Environment variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SECRET_KEY` | Strongly recommended | insecure placeholder | Signs session cookies — **change in production** |
| `DATABASE_URL` | No | `sqlite:///.../docmanager.db` | SQLAlchemy database URL |
| `UPLOAD_DIR` | No | `./uploads` | Where uploaded files are stored |
| `MAX_UPLOAD_SIZE` | No | `0` (unlimited) | Max upload size in bytes; `0` means no app-level cap |

---

## HTTP routes / APIs

The app is primarily a **server-rendered web UI**. JSON endpoints support the interactive parts (search suggest, share, notifications, OCR status, etc.).

### Pages (HTML)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | Home redirect |
| GET/POST | `/register`, `/login` | Auth forms |
| GET | `/logout` | End session |
| GET | `/dashboard` | My Documents |
| GET | `/favorites` | Favorites |
| GET | `/recent` | Recently opened |
| GET | `/shared` | Shared with me |
| GET | `/trash` | Trash |
| GET | `/upload` | Upload page |
| GET | `/documents/{id}` | Document detail / preview shell |
| GET | `/documents/{id}/view` | File stream / view |
| GET | `/documents/{id}/preview-html` | HTML preview body |
| GET | `/documents/{id}/download` | Download file |
| GET | `/documents/{id}/scan-page/{n}` | Scanned page image |

### Main JSON / action APIs

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/documents` | Upload document(s) |
| POST | `/api/folders` | Create folder |
| GET | `/api/documents/status` | Poll indexing status |
| GET | `/api/search/suggest` | Search suggestions (`q`, `scope`, `type`, optional `folder`) |
| POST | `/api/documents/{id}/open` | Record recent open |
| POST | `/documents/{id}/favorite` | Toggle favorite |
| POST | `/documents/{id}/scan` | Run / refresh scan boxes |
| POST | `/documents/{id}/delete` | Move document to Trash |
| POST | `/documents/{id}/retry` | Retry failed OCR |
| POST | `/api/documents/{id}/edit-word/*` | Desktop Word edit / autosave (Windows) |
| POST | `/api/documents/{id}/edit-excel/*` | Desktop Excel edit / autosave (Windows) |
| POST | `/api/documents/{id}/edit-ppt/*` | Desktop PowerPoint edit / autosave (Windows) |
| POST | `/folders/{id}/delete` | Move folder to Trash |
| GET | `/api/users/suggest` | Find users to share with |
| POST | `/api/documents/{id}/share` | Share a document |
| GET | `/api/documents/{id}/shares` | List shares |
| DELETE | `/api/shares/{id}` | Remove share |
| GET/POST | `/api/documents/{id}/comments` | Comments |
| GET | `/api/notifications` | Unread/share notifications |
| POST | `/api/notifications/read` | Mark notifications read |

There is no separate public third-party REST product API key. Auth is cookie-session based after login.

Interactive OpenAPI docs (if enabled by FastAPI defaults):  
`http://127.0.0.1:8000/docs`

---

## Installation

### 1. Clone the repository

```bash
git clone https://github.com/<your-username>/<your-repo>.git
cd <your-repo>
```

### 2. Create and activate a virtual environment

```bash
python -m venv .venv
```

**Windows (PowerShell / CMD):**

```bash
.venv\Scripts\activate
```

**macOS / Linux:**

```bash
source .venv/bin/activate
```

### 3. Install PaddlePaddle (CPU) first

PaddleOCR depends on PaddlePaddle. Install the CPU wheel before app dependencies:

```bash
python -m pip install --upgrade pip
python -m pip install paddlepaddle==3.2.0 -i https://www.paddlepaddle.org.cn/packages/stable/cpu/
```

> If that index is slow or unavailable in your region, follow the official PaddlePaddle install guide for your OS/CPU/GPU:  
> https://www.paddlepaddle.org.cn/install/quick

### 4. Install application packages

```bash
python -m pip install -r requirements.txt
```

### 5. Configure environment

```bash
# Windows
copy .env.example .env

# macOS / Linux
cp .env.example .env
```

Edit `.env` and set a long random `SECRET_KEY`.

### 6. (Automatic) database & uploads

On first start the app will:

- create `docmanager.db` if missing
- create `uploads/` if missing
- preload OCR models (may take several minutes the first time)

No manual SQL migration step is required for the default setup.

---

## How to run

```bash
python run.py
```

Then open:

- Local: [http://127.0.0.1:8000](http://127.0.0.1:8000)
- Optional public tunnel (example): `ngrok http 8000` — useful for testing the mobile UI on a phone

Default bind: `127.0.0.1:8000` with auto-reload (`run.py`).

Stop the server with `Ctrl+C`.

### Quick smoke test

1. Register a new account  
2. Upload an image or PDF  
3. Wait until indexing status becomes **ready**  
4. Search by a word visible in the file  
5. Open preview → try Download / Scan  
6. Share with a second account and check **Shared** + notification bell  

---

## How the system works

```text
Browser (desktop / Android)
        │
        ▼
FastAPI + Jinja2 templates + static JS/CSS
        │
        ├── Session cookie auth
        ├── SQLAlchemy ──► SQLite (metadata, shares, OCR text)
        └── Disk uploads/ (original files)
                    │
                    ▼
           BackgroundTasks worker
                    │
        ┌───────────┴───────────┐
        ▼                       ▼
 Native extract              PaddleOCR
 (PDF text / Office)     (images / scanned PDF)
        │                       │
        └───────────┬───────────┘
                    ▼
           document_pages.content
                    ▼
           Search (filename + ILIKE on content)
```

1. User uploads a file → stored under `uploads/`, row created with `pending`.  
2. A background task extracts text → status `processing` then `ready` or `failed`.  
3. Search matches **filename** or **page content** (content only when `ready`).  
4. Preview / Scan / Share / Comments call the JSON/HTML routes above.

OCR models used: lightweight **PP-OCRv5 mobile** detector + **English** recognizer. Large images are downscaled (longest side ~1280) for CPU speed.

---

## Supported files

| Type | Extensions | Extraction |
|------|------------|------------|
| Images | `.png`, `.jpg`, `.jpeg`, `.tiff`, `.tif` | PaddleOCR |
| PDF | `.pdf` | Native text if enough text per page, else OCR |
| Word | `.docx` | Native (`python-docx`); View as PDF via Word when available |
| Excel | `.xlsx` | Native (`openpyxl`) |
| PowerPoint | `.pptx` | Native (`python-pptx`); View as PDF via PowerPoint when available |
| Text | `.txt` | Native |
| Video | `.mp4`, `.webm`, `.mov`, `.mkv`, `.avi`, `.m4v`, `.wmv`, `.mpeg`, `.mpg`, `.3gp` | None (storage + filename search only) |

- Legacy `.doc` / `.xls` / `.ppt` are **not** supported.  
- Default max upload size: **unlimited** (`MAX_UPLOAD_SIZE=0`).

---

## Project layout

```text
app/
  main.py              # FastAPI app, lifespan, static mount
  config.py            # Settings / env
  database.py          # Engine, session, init + light migrations
  models/              # SQLAlchemy models
  routers/             # auth, pages, documents, shares
  services/            # OCR, extraction, documents, shares, recent, …
  templates/           # Jinja2 HTML
  static/              # CSS / JS
uploads/               # User files (gitignored)
docmanager.db          # SQLite DB (gitignored)
run.py                 # Dev server entrypoint
requirements.txt
.env.example
README.md
```

---

## Notes — advantages & limitations

### Advantages

- **Simple to install** — Python venv + SQLite; no Redis/Postgres/Docker required for a basic demo.
- **End-to-end document workflow** — upload → extract → search → preview → download → share.
- **Mixed extraction** — uses native text when possible (faster/more accurate than OCR on digital PDFs and Office files).
- **Multi-user ready** — accounts, per-user libraries, sharing, comments, and notifications.
- **Mobile-aware UI** — drawer menu + bottom tabs; preview hides bottom nav so Download/Scan stay usable.
- **Low ops overhead for demos** — single process (`uvicorn`) is enough for local/classroom use.

### Limitations

- **OCR language** — English models only; Filipino/handwriting accuracy is limited.
- **Search is MVP-grade** — SQLite `LIKE` / `ILIKE`, not full-text search (FTS5/Postgres FTS). Slower and less smart as data grows.
- **No real OCR worker queue** — FastAPI `BackgroundTasks` runs in-process. Concurrent heavy uploads can slow or block the app process.
- **CPU OCR is slow** — first model download is long; large multi-page scanned PDFs can take minutes. No GPU path configured by default.
- **Sort UI** — “Newest First” is still a label; listing is newest-first in code.
- **Premium / Upgrade Storage** — promotional UI only.
- **SQLite concurrency** — fine for small teams/demos; not ideal for many simultaneous writers.
- **Security defaults** — change `SECRET_KEY` before any shared/public deployment; app is not hardened as a multi-tenant SaaS (rate limits, 2FA, virus scanning, etc. are out of scope).
- **File-type coverage** — no `.doc`, email archives, or ZIP bulk import in the default allowlist.
- **Office COM (Windows)** — exact DOCX/PPTX PDF preview and desktop edit need Microsoft Office. First render can take several seconds; hung Office can still delay a request until timeout.
- **Videos** — not OCR’d; large files need disk space and a browser that can play the codec.
- **Not production-packaged** — no Docker Compose, HTTPS reverse-proxy config, or automated backup story included.

### Practical recommendations

1. Always set a strong `SECRET_KEY` before exposing the app (ngrok or server).  
2. Do not commit `.env`, `docmanager.db`, or `uploads/`.  
3. For classrooms/demos, prefer smaller PDFs/images while OCR models warm up.  
4. For larger libraries later: add SQLite FTS5 (or PostgreSQL) and a dedicated OCR queue. On Windows, keep Microsoft Office installed if you want exact Word/PowerPoint PDF previews.

---

## License

Add a license file if you publish this repository publicly (e.g. MIT). Until then, all rights remain with the project author.
