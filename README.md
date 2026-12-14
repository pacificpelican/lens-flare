# Lens Flare - Photo Archiver

<img src="src/frontend/public/images/lens-flare-announcement-logo.png" alt="Lens Flare Logo" width="80" height="80" />

A desktop-first web app for archiving, organizing, and editing digital photos with AI-powered descriptions.

## Project Status

✅ **Core Features Complete** — Photo archiving, AI descriptions, editing, webcam capture, and user management are fully implemented. Continuing refinement and browser compatibility work.

## Contents

- [Features at a Glance](#features-at-a-glance)
- [Architecture Overview](#architecture-overview)
- [Site Layout](#site-layout)
- [Database Schema](#database-schema)
- [Authentication Flow](#authentication-flow)
- [API Routes](#api-routes)
- [Setup & Development](#setup--development)
- [Configuration](#configuration)
- [Testing](#testing)
- [Deployment](#deployment)
- [Documentation](#documentation)

## Features at a Glance

- **Archive photos**: upload one or many photos at once (up to 50 per request, 500 MB per file) or take them with your webcam or phone camera.
- **Supported formats**: JPEG, PNG, WebP, AVIF, GIF, and HEIC/HEIF (iPhone photos), plus Canon CRW/CR2, Nikon NEF, and Sony ARW raw files. Which raw files can be shown in the browser depends on what Sharp can decode.
- **Keep originals**: the uploaded file is never modified. HEIC photos get an additional JPEG copy for viewing in the browser. Edits are saved as a separate version and can be reverted.
- **EXIF metadata**: camera, lens, exposure, ISO, focal length, GPS, and dates are read automatically and shown in the photo info panel.
- **AI descriptions**: an optional vision model (local Ollama, OpenAI, or Anthropic) writes descriptions in the background. Uploaded and camera photos appear in the gallery without waiting for a description.
- **Organize & find**: titles, descriptions, and tags, plus text search and filters for tag, date range, camera model, and ISO.
- **Edit**: in-browser editor with crop, rotate, brightness/contrast, saturation/hue, filters (including an adjustable, smooth Gaussian-style blur), lens flare effects (classic, anamorphic, and starburst, with a light source you place by clicking), and undo/redo. Edits are saved at the photo's full resolution (up to 64 MP / 16,384 px per side, the browser canvas limit), as high-quality JPEG with the original's EXIF for photos, or lossless PNG for PNG/GIF originals.
- **Export & print**: export to JPEG, PNG, WebP, AVIF, or TIFF with optional resize and watermark text, or download a PDF contact sheet of the photo plus its metadata.
- **Accounts**: JWT login with refresh tokens, invite-code or open registration, email password reset, and full account deletion.
- **Experimental image generation**: generate an image from a text prompt with an Ollama image model (macOS only).

## Architecture Overview

### Tech Stack

**Frontend:**
- React 18 + TypeScript
- Vite (build & dev server)
- Tailwind CSS + custom CSS (design system)
- Axios (API client)

**Backend:**
- Node.js + Express
- TypeScript
- JWT-based authentication with refresh tokens
- Sharp (image processing & resizing)
- ExifParser (EXIF data extraction), with an Exifr fallback for malformed optional metadata sections (such as Rewindpix interoperability pointers). Original files are not modified; reopening an existing photo also retries extraction for its info panel.
- HEIC/HEIF support (e.g. iPhone photos) via `heic-decode` (libheif compiled to WebAssembly, LGPL-3.0), since Sharp's bundled libheif cannot decode HEVC. EXIF and colour profiles are read from the HEIF container directly; a full-resolution sRGB JPEG rendition is stored for viewing, while exports decode the original.
- Originals are always preserved: editor saves are stored as a separate version (with the original's EXIF copied in and orientation reset), exports use the latest version, and "Revert to Original" discards the edit.

**Database:**
- **Local Dev**: SQLite (zero-config)
- **Production**: MySQL / MariaDB (configurable)
- **Abstraction Layer**: Unified IDatabase interface supporting both

**AI Integration:**
- Ollama (local, configurable model)
- Cloud providers: OpenAI, Anthropic (fallback)
- Configurable via environment variables

### Project Structure

```
lens-flare/
├── src/
│   ├── backend/                  # Node.js Express server
│   │   ├── db/                   # IDatabase abstraction (SQLite/MySQL) & schema/migrations
│   │   ├── controllers/          # Request handlers (auth, photo)
│   │   ├── routes/               # API endpoint definitions + upload (multer) config
│   │   ├── middleware/           # JWT auth, account-operation coordination
│   │   ├── services/             # Business logic:
│   │   │   ├── auth.service.ts, password-reset.service.ts, email.service.ts
│   │   │   ├── photo.service.ts, photo-files.service.ts   # records & file versions
│   │   │   ├── exif.service.ts, heif.service.ts           # metadata & HEIC decoding
│   │   │   ├── image-processing.service.ts, watermark.service.ts
│   │   │   ├── photo-pdf.service.ts                       # PDF contact sheets
│   │   │   └── ai-description.service.ts, ai-image.service.ts
│   │   ├── config.ts             # Environment & config management
│   │   └── server.ts             # App bootstrap
│   │
│   ├── frontend/                 # React + Vite SPA
│   │   ├── public/images/        # Logos (incl. the loading-screen logo)
│   │   ├── src/
│   │   │   ├── pages/            # Route-level pages (see Site Layout)
│   │   │   ├── components/       # Dialogs, editor, grid, camera, loading screen, etc.
│   │   │   ├── context/          # AuthContext (session state)
│   │   │   ├── services/api.ts   # Axios client with token refresh
│   │   │   ├── App.tsx           # Routes
│   │   │   └── main.tsx          # Entry point
│   │   ├── vite.config.ts        # Dev server (port 5173, proxies /api → 3000)
│   │   ├── tailwind.config.js
│   │   └── index.html
│   │
│   └── shared/                   # Code shared by backend & frontend
│       ├── types.ts              # API & model types
│       ├── photo-files.ts        # Which file version to view/export
│       ├── export-options.ts     # Export limits (watermark length, max size)
│       └── image-generation.ts   # Prompt limits
│
├── tests/                        # node:test suites (*.test.mjs)
├── docs/                         # Architecture notes & phase history (see Documentation)
├── uploads/                      # Stored photo files (created at startup)
├── .env.example                  # Environment template
├── package.json
├── tsconfig.json / tsconfig.backend.json
└── README.md
```

## Site Layout

The frontend is a single-page app built with React Router ([App.tsx](src/frontend/src/App.tsx)). A short animated loading screen shows while the app checks the saved session.

| Path | Page | Access | What's there |
|------|------|--------|--------------|
| `/` | Landing page | Public (signed-in users go to `/gallery`) | Marketing overview, sign-in modal, and a camera you can use without an account (download/share the shot) |
| `/login` | Login / register | Public | Sign-in form; `?mode=register` opens the registration form (invite code when required) |
| `/register` | Register | Public | Account registration |
| `/forgot-password` | Forgot password | Public (requires email to be configured) | Request a reset email |
| `/reset-password?token=…` | Reset password | Public | Set a new password from the emailed link |
| `/gallery` | Gallery | Signed in | Contact-sheet grid, upload, camera, search, filters, PDF print of the filtered results, image generation, settings |
| `/photo/:photoId` | Photo detail | Signed in | Full image, EXIF info panel, title/description/tags editing, AI description, image editor, revert to original, export, single-photo PDF, delete |

The **Settings** dialog (from the gallery or photo page) includes terms, privacy, system/debug info, and account deletion. Every page except the landing page shows the shared footer.

## Database Schema

### Users
- `id` (UUID, PK)
- `email` (unique)
- `username` (optional, unique)
- `password_hash` (bcrypt)
- `created_at`, `updated_at`

### Photos
- `id` (UUID, PK)
- `user_id` (FK → users)
- `filename` (the untouched original upload), `original_filename`
- `display_filename` (browser-viewable rendition for HEIC/HEIF originals, nullable)
- `edited_filename` (latest editor version, nullable)
- `title`, `user_description`, `ai_description`
- `exif_data` (JSON)
- `file_size`, `mime_type`
- `upload_date`, `created_at`, `updated_at`

### Tags
- `id` (UUID, PK)
- `user_id` (FK → users)
- `photo_id` (FK → photos)
- `tag_name`
- `created_at`

### Refresh Tokens
- `id` (UUID, PK)
- `user_id` (FK → users)
- `token` (unique, hashed)
- `expires_at`
- `created_at`

### Password Reset Tokens
- `id` (UUID, PK)
- `user_id` (FK → users)
- `token` (unique)
- `expires_at`, `used_at`
- `created_at`

The schema is created on startup ([schema.ts](src/backend/db/schema.ts)). Columns added later, such as `display_filename` and `edited_filename`, are added to existing databases automatically.

## Authentication Flow

1. **Register/Login** → Generate JWT access token + refresh token
2. **Access Token** → 15-minute lifetime, sent in `Authorization: Bearer` header
3. **Refresh Token** → 7-day lifetime, stored in httpOnly cookie
4. **Token Expiry** → On a 401, the client calls `POST /api/auth/refresh` with the cookie, retries the request, and queues concurrent requests until the refresh completes
5. **Logout** → Revoke all refresh tokens for user and clear the cookie

## API Routes

All responses are JSON in the form `{ success, data?, error? }` unless noted. 🔒 means the route requires an `Authorization: Bearer <access token>` header. In development, Vite proxies `/api` from port 5173 to the backend on port 3000.

### Auth — `/api/auth`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/config` | | Public app configuration: `allowOpenSignups`, `requiresInviteCode`, `emailEnabled` |
| `POST` | `/register` | | Create an account. Body: `email`, `password`, optional `username`, `inviteCode`. Sets the refresh cookie |
| `POST` | `/login` | | Sign in. Body: `email`, `password`. Returns the user and an access token, and sets the refresh cookie |
| `POST` | `/refresh` | cookie | Exchange the `refresh_token` cookie for a new access token |
| `POST` | `/logout` | 🔒 | Revoke the user's refresh tokens and clear the cookie |
| `GET` | `/me` | 🔒 | Current user profile |
| `DELETE` | `/me` | 🔒 | Delete the account and all photo data. Body: `password` |
| `POST` | `/forgot-password` | | Send a password reset email. Body: `email` |
| `POST` | `/validate-reset-token` | | Check a reset token. Body: `token` |
| `POST` | `/reset-password` | | Set a new password. Body: `token`, `newPassword` |

### Photos — `/api/photos`

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/` | 🔒 | List photos. Query: `page` (1), `perPage` (20), `sortBy` (`upload_date`\|`created_at`), `sortOrder` (`asc`\|`desc`), plus the filters below |
| `GET` | `/options/filters` | 🔒 | Available tags, camera models, and ISO values for the filter panel |
| `POST` | `/upload` | 🔒 | Upload photos as `multipart/form-data`: field `photo` (up to 50 files, 500 MB each) and optional `title`. Extracts EXIF data and creates a browser-viewable copy of HEIC files before responding. AI descriptions, when enabled, are available on later reads once generated |
| `POST` | `/generate` | 🔒 | Experimental: generate an image from `prompt` with the Ollama image model and add it to the gallery |
| `GET` | `/print` | 🔒 | Download a PDF of every photo matching the filters (all pages of results). Returns `application/pdf` |
| `GET` | `/:id` | 🔒 | Photo detail with EXIF data and tags |
| `GET` | `/:id/print` | 🔒 | Download a single-photo PDF with its metadata |
| `PUT` | `/:id` | 🔒 | Update `title`, `user_description`, `ai_description` |
| `DELETE` | `/:id` | 🔒 | Delete the photo record and all of its files (original, display copy, edit) |
| `POST` | `/:id/tags` | 🔒 | Add a tag. Body: `tag_name` |
| `DELETE` | `/:id/tags/:tagId` | 🔒 | Remove a tag |
| `POST` | `/:id/replace` | 🔒 | Save an edited version (`multipart/form-data`, field `file`). The original is kept, and its EXIF data is copied into the edit |
| `POST` | `/:id/revert` | 🔒 | Discard the edited version and show the original again |
| `POST` | `/:id/export` | 🔒 | Export the latest version (the edit if one exists, otherwise the original) as a file download. Body: `format` (`jpeg`\|`png`\|`webp`\|`avif`\|`tiff`, default `jpeg`), `quality` (1–100, default 80), optional `resize` `{ width, height }` (1–16383 px) and `watermarkText` (≤ 200 characters, drawn bottom-right). The stored photo is not changed |
| `GET` | `/files/:filename` | | Serve a stored file by its generated filename |

**Filters** (for `GET /` and `GET /print`): `search` (matches title, user description, and AI description), `tags` (repeatable), `startDate`, `endDate`, `cameraModel`, `iso`.

### Other

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/health` | Health check |
| `GET` | `/api/system-info` | Database type, AI provider/model, and environment (shown in Settings) |
| `GET` | `/uploads/*` | Static access to the uploads directory |

> Stored files use random generated names and are served without authentication, so anyone who has a file's URL can view it.

## Setup & Development

### Prerequisites
- Node.js 18+
- npm or yarn
- (Optional) Ollama for local AI descriptions
- (Optional) MySQL 8+ for production database

### Quick Start

1. **Clone and install:**
   ```bash
   npm install
   ```

2. **Configure environment:** Copy the template, then edit `.env` with your settings.
   ```bash
   cp .env.example .env
   ```

3. **Generate JWT secrets:** Run this command twice and put the two different values in `.env` as `JWT_SECRET` and `REFRESH_TOKEN_SECRET`.
   ```bash
   openssl rand -hex 32
   ```

4. **Run dev server:**
   ```bash
   npm run dev
   ```

   This starts:
   - Backend: `http://localhost:3000`
   - Frontend: `http://localhost:5173`

### Individual Development

Run the backend on its own:

```bash
npm run dev:backend
```

This builds the backend and starts it; restart the command after backend changes.

Run the frontend with hot reload:

```bash
npm run dev:frontend
```

### Photo PDF

Use the printer button beside the gallery filters to download a PDF of all photos matching the current search and filters, including results on other gallery pages. Each photo has its own page with its stored metadata; long metadata may continue onto additional pages. The final page contains Lens Flare information and its GitHub URL. Missing or unsupported images are marked in the PDF, while their metadata remains available.

### Building for Production

Outputs to `dist/backend/` and `src/frontend/dist/`

```bash
npm run build
```

## Configuration

### Environment Variables

See `.env.example` for all options. Key variables:

| Variable | Description | Default |
|----------|-------------|---------|
| `NODE_ENV` | Environment | `development` |
| `PORT` | Server port | `3000` |
| `HOST` | Server bind address | `0.0.0.0` |
| `CORS_ORIGIN` | Comma-separated allowed frontend origins | `http://localhost:5173,http://localhost:5174` |
| `APP_URL` | Public app URL used in password reset links | `http://localhost:5173` |
| `COOKIE_SECURE` | Override secure refresh-cookie setting (`true` for HTTPS, `false` for plain HTTP) | defaults to `true` in production |
| `JWT_SECRET`, `REFRESH_TOKEN_SECRET` | Token signing secrets (**required**) | — |
| `DATABASE_TYPE` | `sqlite` or `mysql` | `sqlite` |
| `SQLITE_PATH` | SQLite file path | `lens-flare.db` |
| `AI_ENABLED` | Enable AI features | `true` |
| `AI_PROVIDER` | `ollama`, `openai`, `anthropic`, `none` | `ollama` |
| `OLLAMA_ENDPOINT` | Local Ollama server | `http://localhost:11434` |
| `OLLAMA_MODEL` | Ollama vision model for photo descriptions | `llava:latest` |
| `OLLAMA_IMAGE_MODEL` | Ollama model for generating images from prompts | `x/flux2-klein:4b` |
| `ALLOW_OPEN_SIGNUPS` | `false` requires an invite code to register | `true` |
| `INVITE_CODES` | Comma-separated invite codes | (empty) |
| `EMAIL_PROVIDER` | `mailgun`, `smtp`, or `none` (disables password reset) | see `.env.example` |
| `EMAIL_FROM` | Sender address for emails | — |

### Database Configuration

**SQLite (default, local dev):**
```env
DATABASE_TYPE=sqlite
SQLITE_PATH=lens-flare.db
```

**MySQL (production):**
```env
DATABASE_TYPE=mysql
MYSQL_HOST=localhost
MYSQL_PORT=3306
MYSQL_USER=root
MYSQL_PASSWORD=secret
MYSQL_DATABASE=lens_flare
```

### AI Configuration

#### Setting Up Ollama

Ollama runs a vision model locally to generate photo descriptions. It is optional: uploads still work without it.

1. Download and install Ollama from [ollama.com](https://ollama.com/download). On macOS, open the Ollama app to start its server. On Linux, start the server if it is not already running:

   ```bash
   ollama serve
   ```

2. Download the vision model used by `.env.example`:

   ```bash
   ollama pull llava:latest
   ```

   Model downloads can be large and require sufficient disk space and memory. You can use another Ollama vision model by pulling it and setting `OLLAMA_MODEL` to its name.

3. Check that the server is responding and the model is listed:

   ```bash
   ollama list
   ```

4. Configure the following values in `.env`, then start or restart the backend:

   ```env
   AI_ENABLED=true
   AI_PROVIDER=ollama
   OLLAMA_ENDPOINT=http://localhost:11434
   OLLAMA_MODEL=llava:latest
   ```

The endpoint defaults to `http://localhost:11434`, and the model defaults to `llava:latest`. If Ollama is unavailable or generation fails, the upload continues without an AI description. Set `AI_ENABLED=false` to disable AI descriptions.

#### Generating Images (experimental)

The `</>` button next to the print button on the gallery page opens a prompt dialog. The image is generated by the Ollama model in `OLLAMA_IMAGE_MODEL` (separate from `OLLAMA_MODEL`, which writes descriptions) and is added to the gallery when finished. It requires `AI_PROVIDER=ollama`.

```env
OLLAMA_IMAGE_MODEL=x/flux2-klein:4b
```

Ollama's image generation is experimental and currently macOS-only. Pull the model with `ollama pull x/flux2-klein:4b` and use the exact name from `ollama list`.

**OpenAI (cloud):**
```env
AI_ENABLED=true
AI_PROVIDER=openai
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4-vision
```

## Design System

### Color Palette
- **Primary**: Purple (`#7c3aed`)
- **Backgrounds**: Light grays (`#fafafa`, `#f5f5f5`)
- **Text**: Dark gray (`#1f2937`)
- **Borders**: Subtle translucent gray

### Key Design Principles
- Translucency for depth
- Sharp corners (4-6px radius) on UI elements
- Glassy borders around photo previews (contact sheet)
- Large, readable sans-serif typography
- Purple accent color for interactive elements
- Minimal, clean layout

## Features (Roadmap)

### ✅ Complete
- [x] Project structure & tooling setup
- [x] Database abstraction (SQLite/MySQL)
- [x] Authentication (JWT + refresh tokens)
- [x] User registration & login
- [x] Environment-based configuration
- [x] Photo upload & storage (single & batch)
- [x] Contact sheet grid UI with search & filtering
- [x] Photo detail page with EXIF data display
- [x] Photo tagging system
- [x] AI description generation (Ollama integration with cloud provider fallback)
- [x] Image processing (resize, format conversion, AVIF export)
- [x] Filtered photo PDF export with metadata
- [x] Photo deletion with confirmation
- [x] Image editor (crop, undo/redo, color adjustments)
- [x] Webcam integration (authenticated users)
- [x] User settings & preferences (terms, privacy, debug info)
- [x] Account deletion with photo and account data removal
- [x] Marketing landing page
- [x] Unauthenticated camera access
- [x] Web Share API support (mobile download/share)
- [x] Password reset via email (configurable providers: Mailgun, SMTP)
- [x] Registration controls (open signup, invite codes)
- [x] Email feature toggle (gracefully disable password reset if no email configured)
- [x] HEIC/HEIF (iPhone) photo support
- [x] Preserved originals with separate edited versions and revert
- [x] Export resizing and watermark text
- [x] Experimental prompt-to-image generation (Ollama)

### 🚧 In Progress
- [ ] Browser compatibility refinements (camera rendering on Edge/Firefox)

### 📋 Planned
- [ ] Batch export options
- [ ] Photo organization by date/album
- [ ] Advanced AI features (auto-tagging, smart organization)
- [ ] Offline sync support
- [ ] Mobile app (Electron/React Native)
- [x] Docker image and Compose deployment

## Development Notes

### Deleting an Account
Signed-in users can delete their account from Settings > Account after confirming their password. This removes their account, sessions, photo records, tags, and the photo files referenced by those records. The action cannot be undone. Backups, data sent to external AI providers, and previously orphaned files that are no longer associated with a photo record are not removed.

Photo changes and account deletion are coordinated within one backend process. Deployments running multiple backend processes must stop other instances and active uploads before deleting an account.

### Adding New Database Queries
Use the `db.query<T>()` and `db.run()` methods from the unified `IDatabase` interface. They work identically on both SQLite and MySQL.

### Adding New API Routes
1. Create controller in `src/backend/controllers/`
2. Create routes in `src/backend/routes/`
3. Register routes in `src/backend/server.ts`
4. Add types to `src/shared/types.ts`

### Styling
- Use Tailwind for utility classes
- Custom CSS in component `.css` files for design system compliance
- CSS variables in `src/frontend/src/index.css` for theming

## Testing

Run the backend test suites (builds the backend, then runs `node --test tests/*.test.mjs`):

```bash
npm test
```

| Suite | Covers |
|-------|--------|
| `tests/account-deletion.test.mjs` | Account deletion removes only that user's data and files, and is coordinated with in-flight operations |
| `tests/photo-exif.test.mjs` | EXIF capture dates, recovering metadata for existing files, and HEIC EXIF/colour profiles |
| `tests/photo-versions.test.mjs` | Migration of the version columns, edits stored beside preserved originals, and revert |
| `tests/photo-pdf.test.mjs` | Filtered multi-page PDF export with metadata |
| `tests/photo-watermark.test.mjs` | Watermarked exports in every format, orientation, and small images |
| `tests/image-generation.test.mjs` | Image model streaming, error handling, and saving generated images |

Frontend changes are checked with `npm run build:frontend`. Frontend unit tests and end-to-end tests are planned.

## Deployment

### Docker Compose (recommended)

Docker serves the built frontend and API on the same origin. Photo uploads and the SQLite database are kept in named volumes, not in the container image. The multi-stage image is about 120 MB in the verified local build; it contains the production dependencies and built app, not user photos.

1. Install Docker Desktop (Windows/macOS) or Docker Engine + Compose (Linux).
2. Create `.env` from `.env.example`, then set two different strong values for `JWT_SECRET` and `REFRESH_TOKEN_SECRET`. `openssl rand -hex 32` generates a secret.
3. From the project folder (the one containing `docker-compose.yml`), build and start the app the first time:

   ```bash
   docker compose up -d --build
   ```

4. Open [http://localhost:3000](http://localhost:3000). Check status with `docker compose ps` and logs with `docker compose logs -f`.

After the first build, run `docker compose up` from the same folder to reuse the existing image and see logs in the terminal. Use `docker compose up -d` to run in the background instead. After pulling code changes, run `docker compose up -d --build` again so the container runs the updated app.

The Compose file maps the app to port 3000 by default. Optional overrides can be set in `.env` or the shell:

| Variable | Purpose | Default |
|----------|---------|---------|
| `DOCKER_PORT` | Host port | `3000` |
| `DOCKER_APP_URL` | Public URL used in reset emails; set this to your HTTPS URL when behind a reverse proxy | `http://localhost:3000` |
| `DOCKER_OLLAMA_ENDPOINT` | Ollama URL reachable from the container | `http://host.docker.internal:11434` |
| `DOCKER_COOKIE_SECURE` | Refresh-cookie secure flag; keep `true` for HTTPS, set `false` only for plain-HTTP LAN access | `true` |

For an Ollama server on another host, set `DOCKER_OLLAMA_ENDPOINT` to its address. In Docker Desktop, `host.docker.internal` refers to the host machine. Image generation remains macOS-only as noted in the AI configuration.

The `lens-flare-data` and `lens-flare-uploads` volumes survive container recreation and image upgrades. Back them up regularly; deleting the volumes permanently deletes the database and uploaded photos. The container runs as an unprivileged user. For production on the public internet, put it behind HTTPS and keep `DOCKER_COOKIE_SECURE=true`.

To stop the app without deleting data:

```bash
docker compose down
```

### Manual deployment

```bash
npm run build                  # → dist/backend/ and src/frontend/dist/
NODE_ENV=production node dist/backend/server.js
```

The backend serves the built frontend, API, and uploaded files on the same origin. Persist and back up both the SQLite database and `uploads/`. Use MySQL/MariaDB for multi-user deployments and run a single backend process (see [Deleting an Account](#deleting-an-account)).

## Documentation

Design notes and the history of each build phase are in [`docs/`](docs/):

**Architecture & planning**
- [Architecture Decisions](docs/ARCHITECTURE_DECISIONS.md): ADRs covering the database abstraction, auth, and tech stack
- [Frontend Plan](docs/FRONTEND_PLAN.md): original frontend roadmap
- [Session Summary](docs/SESSION_SUMMARY.md): initial architecture discussion and project setup
- [Prompt](docs/prompt.md): original project prompt, retained as written

**Phase history**

| Phase | Topic | Documents |
|-------|-------|-----------|
| 1 | Architecture & auth UI | [Summary](docs/PHASE_1_SUMMARY.md) |
| 2 | Photo management (CRUD & gallery) | [Summary](docs/PHASE_2_SUMMARY.md) |
| 3 | EXIF, AI descriptions, image processing | [Summary](docs/PHASE_3_SUMMARY.md) |
| 4 | Camera capture | [Summary](docs/PHASE_4_SUMMARY.md) · [Quick start](docs/PHASE_4_QUICKSTART.md) · [Checkpoint](docs/SESSION_CHECKPOINT.md) |
| 5 | Search & filtering | [Summary](docs/PHASE_5_SUMMARY.md) · [Quick start](docs/PHASE_5_QUICKSTART.md) · [Checkpoint](docs/PHASE_5_CHECKPOINT.md) |
| 6 | Image editor | [Summary](docs/PHASE_6_SUMMARY.md) · [Quick start](docs/PHASE_6_QUICKSTART.md) · [Checkpoint](docs/PHASE_6_CHECKPOINT.md) |
| 7 | Editor: crop, undo/redo, colour | [Summary](docs/PHASE_7_SUMMARY.md) · [Quick start](docs/PHASE_7_QUICKSTART.md) · [Checkpoint](docs/PHASE_7_CHECKPOINT.md) |
| 9 | Landing page & auth modal | [Summary](docs/PHASE_9_SUMMARY.md) · [Completion notes](docs/PHASE_9_COMPLETE.md) · [Checkpoint](docs/CHECKPOINT_PHASE_9.md) |

The phase documents are historical snapshots: later work (e.g. HEIC support, preserved originals, PDF export, watermarks) is described in this README rather than in a phase doc.

## Credits

**Created by** [Daniel McKeown](https://danieljmckeown.com)

## License

ISC — see [LICENSE.md](LICENSE.md). The application remains under ISC; the HEIC decoder's transitive dependency `libheif-js` is separately licensed under LGPL-3.0 (its license is included with the dependency). When distributing the app or Docker image, preserve that license and notices and review LGPL-3.0's requirements for providing the library's corresponding source and allowing replacement/modification of the library. The LGPL does not by itself relicense the application's own code, but this summary is not legal advice; get legal review before commercial redistribution.
