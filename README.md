# 4th & Long

**AI-powered fantasy football intelligence. Start/sit reasoning and automated lineup management for ESPN and Sleeper.**

4th & Long helps you make smarter fantasy football decisions with AI-generated insights about which players to start, sit, and add. Connect your ESPN or Sleeper league, enable Auto-Pilot for hands-off optimization, and get recommendations delivered directly to your roster page via our browser extension or web dashboard.

## Features

### 📊 **Start/Sit Recommendations**
- Real-time AI analysis of your roster with detailed reasoning
- Injury-aware suggestions that account for player health, bye weeks, and game availability
- Weekly projections and depth chart intelligence
- Works on ESPN fantasy football and Sleeper leagues

### 🤖 **Auto-Pilot (Subscription)**
Automated lineup management that executes on your behalf:
- **Daily lineup optimization** — sets your best-projected roster daily during the season
- **Waiver wire automation** — adds breakout players and proposes strategic drops
- **Injury response** — handles unexpected player status changes
- **Bench stashing** — identifies injured-but-returning players worth grabbing early

### 🧩 **Browser Extension**
- Instant start/sit badges directly on ESPN fantasy pages
- Real-time extension sidebar with AI-generated recommendations
- One-click approval for lineup changes (no auto-execution)
- Sleeper league read-only support

### 🌐 **Web Dashboard**
- Full-featured account management and league connections
- Activity log tracking all Auto-Pilot decisions
- Subscription and billing management
- Privacy-first design with zero third-party analytics

## Tech Stack

### Web App
- **Framework:** Next.js 16 (React 19, TypeScript)
- **Styling:** Tailwind CSS
- **Database & Auth:** Supabase (PostgreSQL, Auth)
- **AI:** Anthropic Claude (Haiku/Sonnet models)
- **Payments:** Stripe
- **Deployment:** Vercel

### Browser Extension
- **Build:** WXT (Manifest V3)
- **UI:** React with shadow DOM injection
- **Target:** Chrome, Firefox
- **Storage:** chrome.storage for persistence
- **Hosts:** fantasy.espn.com, sleeper.com

### Data Sources
- **ESPN Fantasy API** (ESPN session cookies)
- **Sleeper API** (read-only)
- **Sportradar** (NFL stats and injury data)

## Getting Started

### Prerequisites
- Node.js 18+ and npm/pnpm
- Supabase project (database + auth)
- Anthropic API key
- Stripe account (for subscription features)
- Sportradar API key (for injury/stats data)

### Installation

```bash
# Clone the repository
git clone https://github.com/jollykyles/fourth-and-long.git
cd fourth-and-long

# Install dependencies
npm install

# Set up environment variables
cp .env.example .env.local
# Edit .env.local with your credentials:
# - NEXT_PUBLIC_SUPABASE_URL
# - SUPABASE_SERVICE_ROLE_KEY
# - ANTHROPIC_API_KEY
# - STRIPE_SECRET_KEY
# - SPORTRADAR_ACCESS_LEVEL / SPORTRADAR_API_KEY
```

### Running Locally

```bash
# Web app (dev server at http://localhost:3000)
npm run dev

# Browser extension
cd extension
npm run dev

# Tests
npm test
npm test:watch

# Linting
npm run lint
```

### Building

```bash
# Web app production build
npm run build
npm start

# Browser extension builds
cd extension
npm run build          # Chrome
npm run build:firefox  # Firefox
npm run zip           # Create distributable package
```

## Project Structure

```
.
├── app/                      # Next.js app directory (web dashboard)
│   ├── (app)/               # Authenticated pages
│   ├── auth/                # Authentication (login, signup)
│   ├── privacy/             # Privacy policy
│   └── api/                 # Backend API routes
├── components/              # React components (web + shared)
├── lib/                     # Shared utilities
│   ├── auth/               # Authentication helpers
│   ├── crypto/             # Encryption (AES-256-GCM)
│   ├── espn/               # ESPN API client
│   ├── claude/             # Claude AI wrapper
│   ├── signals/            # Player scoring signals
│   ├── supabase/           # Database helpers
│   └── recommendations/    # Decision engine
├── supabase/               # Database migrations & RLS policies
├── extension/              # Browser extension source (WXT)
│   ├── components/         # Extension UI components
│   ├── entrypoints/        # Content scripts & background worker
│   └── lib/                # Extension utilities
├── public/                 # Static assets
└── tests/                  # Vitest specs
```

## Key Architecture

### Decision Pipeline
1. **Signal Generation** — Fetch ESPN/Sleeper roster, NFL stats, injury data, preseason rank
2. **Claude Analysis** — Generate start/sit/add verdicts with reasoning
3. **Conflict Resolution** — Cross-check decisions against health, bye weeks, rank
4. **Queue & Execute** — Store pending decisions, execute during daily/hourly cron
5. **Result Logging** — Track all recommendations and outcomes in audit log

### Security
- **Encrypted Storage** — ESPN credentials stored encrypted at-rest (AES-256-GCM)
- **Service-Role Isolation** — Admin database operations isolated to server-side cron routes
- **Token Hashing** — Extension bearer tokens stored as SHA-256 hashes
- **RLS Policies** — Supabase Row-Level Security enforces user data isolation
- **No Analytics** — Zero third-party tracking or data selling

### Database Schema
Core tables:
- `profiles` — User accounts
- `leagues` — Connected ESPN/Sleeper leagues
- `subscriptions` — Stripe entitlements
- `autopilot_pending_decisions` — Queued decisions awaiting execution
- `recommendations` — Generated verdicts with reasoning
- `extension_tokens` — Long-lived API tokens for browser extension
- `audit_log` — Complete history of all actions

## API Routes

### Authentication
- `POST /api/auth/signup` — Register account
- `POST /api/auth/signin` — Login
- `GET /api/auth/callback` — OAuth callback

### Leagues
- `GET /api/leagues` — List connected leagues
- `POST /api/leagues` — Connect ESPN/Sleeper league
- `DELETE /api/leagues/[id]` — Disconnect league
- `POST /api/leagues/[id]/autopilot-enable` — Enable Auto-Pilot for league

### Autopilot
- `GET /api/autopilot/status` — Check Auto-Pilot status
- `GET /api/autopilot/activity` — Fetch decision history
- `POST /api/autopilot/decide` — Generate recommendations (cron)
- `POST /api/autopilot/execute` — Execute pending decisions (cron)

### Extension
- `POST /api/extension/auth` — Mint extension bearer token
- `GET /api/extension/roster/[leagueId]` — Get synced roster
- `GET /api/extension/recommendations` — Get current verdicts

## Deployment

### Web App
Automatically deployed to Vercel on every push to main:
```bash
git push origin main
# Vercel builds and deploys automatically
```

### Database Migrations
```bash
# Apply pending migrations
supabase migration list
supabase migration resolve [migration_name]
```

### Cron Jobs
Scheduled via GitHub Actions (see `.github/workflows/`):
- `refresh-player-intelligence.yml` — Hourly player signal refresh
- `autopilot-decide.yml` — Daily lineup/waiver decisions
- `autopilot-lineup-recheck.yml` — Hourly urgent lineup fixes
- `autopilot-execute.yml` — Daily decision execution

## Contributing

This is a personal project. For feedback or issues:
- **GitHub Issues** — Bug reports and feature requests
- **Email** — support@4thandlong.gg

## Privacy

User data handling:
- **ESPN credentials** — Encrypted at-rest, decrypted only in-memory for ESPN API calls
- **Lineup decisions** — Stored for decision history; never shared or sold
- **Third-party data** — No analytics, no advertising, no data brokers
- **Deletion** — Contact support@4thandlong.gg to delete account and all data

See [Privacy Policy](https://4thandlong.gg/privacy) for full details.

## License

This project is proprietary and not licensed for redistribution.

---

Made with ❤️ for fantasy football. 4th & Long, every Sunday.

**Website:** https://4thandlong.gg  
**Support:** support@4thandlong.gg
