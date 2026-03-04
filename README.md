# GitSpot

A HubSpot-GitHub integration that brings GitHub functionality directly into HubSpot tickets. Create issues, link existing issues, track commits and PRs, and sync comments bidirectionally—all from within HubSpot.

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Project Structure](#project-structure)
- [Setup](#setup)
- [Configuration](#configuration)
- [Usage](#usage)
- [API Reference](#api-reference)
- [Security](#security)
- [Future Enhancements](#future-enhancements)
- [Production Migration](#production-migration)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Features

### Core Functionality
- **Issue Creation**: Create GitHub issues directly from HubSpot tickets with full metadata (labels, assignees, milestones)
- **Issue Linking**: Link existing GitHub issues to tickets for tracking
- **GitHub Projects**: Assign issues to GitHub Projects (v2) with status selection
- **Commit Tracking**: View commits that reference tickets via `TICKET-123` in commit messages
- **PR Visibility**: Track pull request status for linked issues
- **Bidirectional Comment Sync**: Comments flow between HubSpot notes and GitHub issues
- **Real-time Updates**: GitHub webhooks keep everything in sync automatically

### Advanced Features
- **Issue Templates**: Create reusable templates with placeholders like `{{ticket.subject}}`
- **Custom Events**: HubSpot custom behavioral events for reporting and automation
- **User OAuth**: Individual GitHub account connections for accessing private user projects
- **Notification Preferences**: Configure notes, custom events, or both
- **Attachment Support**: Include ticket attachments when creating issues

## Architecture

```
┌─────────────────────┐     ┌─────────────────────┐     ┌─────────────────────┐
│    HubSpot UI       │◄───►│   GCP Cloud         │◄───►│      GitHub         │
│    Extension        │     │   Functions         │     │      API            │
│    (React)          │     │   (Express)         │     │                     │
└─────────────────────┘     └─────────────────────┘     └─────────────────────┘
                                     │
                    ┌────────────────┼────────────────┐
                    ▼                ▼                ▼
            ┌─────────────┐  ┌─────────────┐  ┌─────────────┐
            │  Firestore  │  │ Secret Mgr  │  │  Cloud KMS  │
            │  (Data)     │  │ (Secrets)   │  │ (Encryption)│
            └─────────────┘  └─────────────┘  └─────────────┘
```

### Data Flow

1. **HubSpot → GitHub**: User actions in HubSpot UI trigger API calls to Cloud Functions, which interact with GitHub API
2. **GitHub → HubSpot**: GitHub webhooks notify Cloud Functions of changes, which update Firestore and create HubSpot notes/events
3. **Token Storage**: GitHub OAuth tokens are encrypted with Cloud KMS before storage in Firestore

## Project Structure

```
gitspot/
├── hubspot/                        # HubSpot UI Extension
│   ├── hsproject.json              # HubSpot project config
│   └── src/
│       └── app/
│           ├── app.json            # App manifest
│           ├── cards/
│           │   └── github-card.jsx # Main ticket card component
│           └── settings/
│               └── TemplateSettings.jsx  # Settings page
│
├── cloud/                          # GCP Cloud Functions Backend
│   ├── package.json
│   ├── src/
│   │   ├── index.js                # Express app & Cloud Function entry
│   │   ├── webhooks.js             # Standalone webhook handler
│   │   ├── middleware/
│   │   │   └── security.js         # Auth & security middleware
│   │   ├── routes/
│   │   │   ├── auth.js             # OAuth & settings endpoints
│   │   │   ├── tickets.js          # Ticket-issue operations
│   │   │   ├── repos.js            # Repository metadata
│   │   │   ├── templates.js        # Issue templates CRUD
│   │   │   └── webhooks.js         # GitHub webhook handlers
│   │   └── services/
│   │       ├── github.js           # GitHub API client (Octokit)
│   │       ├── hubspot.js          # HubSpot API client
│   │       ├── firestore.js        # Data persistence layer
│   │       ├── secrets.js          # Secret Manager integration
│   │       └── encryption.js       # KMS encryption service
│   └── scripts/
│       └── migrate-tokens.js       # Token encryption migration
│
└── README.md
```

## Setup

### Prerequisites

- Node.js 20+
- HubSpot Developer Account with a sandbox or production portal
- GitHub Account with permissions to create a GitHub App
- Google Cloud Platform Account with billing enabled

### 1. Create a GitHub App

1. Go to **GitHub Settings → Developer Settings → GitHub Apps**
2. Click **New GitHub App** with these settings:

   | Setting | Value |
   |---------|-------|
   | Name | GitSpot |
   | Homepage URL | Your company URL |
   | Webhook URL | `https://us-central1-PROJECT.cloudfunctions.net/git-spot-api/api/webhooks/github` |
   | Webhook Secret | Generate a secure random string |

3. **Permissions** (Repository):
   - Issues: Read & Write
   - Pull Requests: Read
   - Contents: Read
   - Metadata: Read
   - Projects: Read & Write (for GitHub Projects support)

4. **Subscribe to events**:
   - Issues
   - Issue comment
   - Pull request
   - Push
   - Installation

5. Generate and download a **private key** (.pem file)
6. Note your **App ID** and **Client ID**

### 2. Create GitHub OAuth App (for user connections)

1. Go to **GitHub Settings → Developer Settings → OAuth Apps**
2. Create new OAuth App:
   - **Authorization callback URL**: `https://us-central1-PROJECT.cloudfunctions.net/git-spot-api/api/auth/github/callback`
3. Note the **Client ID** and generate a **Client Secret**

### 3. Create a HubSpot Private App

1. Go to **HubSpot Settings → Integrations → Private Apps**
2. Create a new private app with these scopes:
   - `crm.objects.contacts.read`
   - `crm.objects.companies.read`
   - `crm.objects.custom.read` (for custom events)
   - `tickets`
   - `timeline`
   - `behavioral_events` (for custom events)
3. Copy the **access token**

### 4. Set Up GCP

```bash
# Create project (or use existing)
gcloud projects create gitspot-prod --name="GitSpot"
gcloud config set project gitspot-prod

# Enable required APIs
gcloud services enable \
  cloudfunctions.googleapis.com \
  firestore.googleapis.com \
  secretmanager.googleapis.com \
  cloudkms.googleapis.com \
  cloudbuild.googleapis.com

# Create Firestore database
gcloud firestore databases create --location=us-central1

# Create secrets
gcloud secrets create hubspot-github-app-id --replication-policy="automatic"
gcloud secrets create hubspot-github-private-key --replication-policy="automatic"
gcloud secrets create hubspot-github-webhook-secret --replication-policy="automatic"
gcloud secrets create hubspot-github-hubspot-token --replication-policy="automatic"
gcloud secrets create hubspot-github-oauth-client-id --replication-policy="automatic"
gcloud secrets create hubspot-github-oauth-client-secret --replication-policy="automatic"

# Add secret values
echo -n "YOUR_APP_ID" | gcloud secrets versions add hubspot-github-app-id --data-file=-
cat path/to/private-key.pem | gcloud secrets versions add hubspot-github-private-key --data-file=-
# ... repeat for other secrets
```

### 5. Deploy Backend

```bash
cd cloud

# Install dependencies
npm install

# Deploy main API function
npm run deploy

# The deploy command runs:
# gcloud functions deploy git-spot-api --gen2 --runtime=nodejs20 \
#   --trigger-http --allow-unauthenticated --entry-point=api \
#   --source=. --region=us-central1
```

### 6. Initialize Services

After deployment, initialize KMS encryption and custom events:

1. Open the HubSpot extension settings page
2. Click **"Initialize Custom Events"** button
3. KMS key ring and encryption key are created automatically on first token save

### 7. Deploy HubSpot Extension

```bash
cd hubspot

# Install HubSpot CLI
npm install -g @hubspot/cli

# Authenticate with HubSpot
hs auth

# Upload the project
hs project upload
```

### 8. Install GitHub App

1. Go to your GitHub App settings
2. Click **Install App**
3. Select the organization/account and repositories to grant access

## Configuration

### Portal Settings

Accessible via the Settings page in HubSpot or the API:

| Setting | Type | Description |
|---------|------|-------------|
| `defaultRepository` | string | Pre-selected repo when creating issues |
| `defaultProject` | string | Default GitHub Project ID |
| `commentSyncEnabled` | boolean | Enable bidirectional comment sync |
| `notificationMode` | string | `'both'`, `'notes'`, `'events'`, or `'none'` |
| `ticketReferenceFormat` | string | Format for commit parsing (default: `TICKET-{id}`) |

### Environment Variables

Set in GCP Secret Manager:

| Secret Name | Description |
|-------------|-------------|
| `hubspot-github-app-id` | GitHub App ID |
| `hubspot-github-private-key` | GitHub App private key (PEM) |
| `hubspot-github-webhook-secret` | GitHub webhook secret |
| `hubspot-github-hubspot-token` | HubSpot private app token |
| `hubspot-github-oauth-client-id` | GitHub OAuth client ID |
| `hubspot-github-oauth-client-secret` | GitHub OAuth client secret |

## Usage

### Creating Issues

1. Open a ticket in HubSpot
2. Find the **"GitHub"** card in the sidebar
3. Click **"Create Issue"**
4. Select repository, project (optional), fill in details
5. Click **Create**

The issue is automatically linked to the ticket.

### Linking Existing Issues

1. Click **"Link Existing"** in the GitHub card
2. Select repository and search for the issue
3. Click **"Link Issue"**

### Using Templates

1. Go to **Settings → Issue Templates**
2. Create templates with placeholders:
   - `{{ticket.id}}` - Ticket ID
   - `{{ticket.subject}}` - Ticket subject
   - `{{ticket.content}}` - Ticket description
   - `{{ticket.priority}}` - Priority level
   - `{{ticket.contact_email}}` - Contact email
   - `{{ticket.url}}` - HubSpot ticket URL

### Commit Tracking

Include ticket references in commit messages:

```bash
git commit -m "Fix authentication bug TICKET-456"
```

The commit automatically appears in the ticket's GitHub card and creates a HubSpot note.

### GitHub Projects

1. Connect your GitHub account in Settings (for user-owned projects)
2. When creating an issue, select a Project from the dropdown
3. Optionally set the initial Status column

## API Reference

### Tickets

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/tickets/:ticketId/github` | Get linked issues and repositories |
| POST | `/api/tickets/:ticketId/issues` | Create and link a new issue |
| PUT | `/api/tickets/:ticketId/issues` | Link an existing issue |
| DELETE | `/api/tickets/:ticketId/issues/:issueId` | Unlink an issue |
| PATCH | `/api/tickets/:ticketId/issues/:issueNumber/state` | Close/reopen an issue |
| POST | `/api/tickets/:ticketId/issues/:issueNumber/comments` | Post comment to issue |

### Repositories

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/repos` | List accessible repositories |
| GET | `/api/repos/:owner/:repo/metadata` | Get labels, assignees, milestones, projects |
| GET | `/api/repos/:owner/:repo/issues/search` | Search issues by query |
| GET | `/api/repos/:owner/:repo/templates` | Get issue templates from repo |

### Auth & Settings

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/auth/status` | Check GitHub App installation status |
| GET | `/api/auth/settings` | Get portal settings |
| PUT | `/api/auth/settings` | Update portal settings |
| GET | `/api/auth/github/status` | Check user GitHub connection |
| GET | `/api/auth/github/authorize` | Get OAuth authorization URL |
| DELETE | `/api/auth/github/disconnect` | Disconnect GitHub account |
| POST | `/api/auth/events/initialize` | Initialize HubSpot custom events |

### Templates

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/templates` | List all templates for portal |
| POST | `/api/templates` | Create a new template |
| PUT | `/api/templates/:id` | Update a template |
| DELETE | `/api/templates/:id` | Delete a template |

## Security

### Current Security Posture

| Layer | Implementation | Status |
|-------|----------------|--------|
| **CORS** | Restricted to `*.hubspot.com` and `*.hubspotusercontent.com` | ✅ |
| **Security Headers** | Helmet.js (XSS, clickjacking, MIME sniffing protection) | ✅ |
| **Rate Limiting** | 100 requests/minute per IP | ✅ |
| **Webhook Verification** | HMAC-SHA256 signature verification for GitHub webhooks | ✅ |
| **Request Validation** | Portal ID required for all non-public endpoints | ✅ |
| **Input Sanitization** | Regex validation for path parameters (owner, repo, ticketId) | ✅ |
| **Token Encryption** | AES-256 via GCP Cloud KMS with 90-day automatic rotation | ✅ |
| **XSS Prevention** | HTML escaping in OAuth callback | ✅ |
| **Secrets Management** | GCP Secret Manager (not environment variables) | ✅ |

### Security Architecture

```
Request Flow:
┌─────────┐    ┌─────────┐    ┌─────────────┐    ┌──────────┐
│ HubSpot │───►│  CORS   │───►│ Rate Limit  │───►│  Helmet  │
│ Client  │    │ Check   │    │ (100/min)   │    │ Headers  │
└─────────┘    └─────────┘    └─────────────┘    └──────────┘
                                                       │
                                                       ▼
                              ┌─────────────┐    ┌──────────┐
                              │  Sanitize   │◄───│ Verify   │
                              │  Input      │    │ Portal   │
                              └─────────────┘    └──────────┘
```

### Token Security

GitHub OAuth tokens are encrypted at rest:
- **Algorithm**: AES-256-GCM (Google Symmetric Encryption)
- **Key Management**: GCP Cloud KMS with automatic 90-day rotation
- **Format**: `v1:<base64_ciphertext>` (version prefix for future key rotation)
- **Legacy Support**: Unencrypted tokens are handled gracefully during migration

### Webhook Security

GitHub webhooks are verified using:
- HMAC-SHA256 signature in `X-Hub-Signature-256` header
- Timing-safe comparison to prevent timing attacks

## Future Enhancements

### High Priority

1. **Structured Audit Logging**
   - Replace console.log with structured logging
   - Enable Cloud Logging queries and alerts
   - Track security-relevant events

2. **Multi-tenant Portal Isolation**
   - Add portal-specific data isolation
   - Prevent cross-portal data access

3. **Retry Logic with Exponential Backoff**
   - Handle transient GitHub API failures
   - Queue failed webhook deliveries

### Medium Priority

4. **GitHub App Webhooks for User Accounts**
   - Enable webhooks for user-connected repositories
   - Expand project tracking capabilities

5. **Bulk Operations**
   - Link/unlink multiple issues at once
   - Batch issue creation from ticket lists

6. **Enhanced Search**
   - Full-text search across linked issues
   - Filter by label, assignee, state

### Low Priority

7. **Analytics Dashboard**
   - Issue resolution time metrics
   - Ticket-to-issue correlation stats

8. **Slack/Teams Notifications**
   - Alert on issue state changes
   - Daily digest of open issues per ticket

9. **GitHub Actions Integration**
   - Trigger workflows from HubSpot
   - Display workflow status in card

## Production Migration

### Overview

Migrating from a HubSpot sandbox to production requires:
1. Creating a new HubSpot public/private app in production
2. Updating configuration
3. Migrating data (optional)
4. Re-initializing custom events

### Step-by-Step Migration

#### 1. Create Production HubSpot App

1. Go to your **production** HubSpot portal
2. Navigate to **Settings → Integrations → Private Apps**
3. Create a new private app with the same scopes as sandbox
4. Copy the new **access token**

#### 2. Update GCP Secrets

```bash
# Update the HubSpot token secret
echo -n "NEW_PRODUCTION_TOKEN" | \
  gcloud secrets versions add hubspot-github-hubspot-token --data-file=-
```

#### 3. Update HubSpot Project Configuration

```bash
cd hubspot

# Update hsproject.json with production portal ID
# Edit the file to point to production account

# Re-authenticate with production portal
hs auth

# Upload to production
hs project upload
```

#### 4. Initialize Custom Events

After deploying to production:
1. Open the GitSpot settings page in HubSpot
2. Click **"Initialize Custom Events"**
3. Verify events are created in **HubSpot Settings → Properties → Behavioral Events**

#### 5. Verify GitHub App Installation

1. Ensure the GitHub App is installed on the same org/repos
2. Webhook URL remains the same (points to Cloud Functions)

#### 6. Data Migration (Optional)

If you need to migrate existing ticket-issue links:

```bash
# Export from sandbox Firestore
gcloud firestore export gs://YOUR_BUCKET/sandbox-backup \
  --collection-ids=ticket_links,settings,issue_templates

# Import to production (if using separate project)
gcloud firestore import gs://YOUR_BUCKET/sandbox-backup
```

**Note**: User tokens should NOT be migrated—users will need to reconnect their GitHub accounts in production.

### Migration Checklist

- [ ] Production HubSpot private app created
- [ ] HubSpot access token updated in Secret Manager
- [ ] hsproject.json updated with production portal
- [ ] HubSpot extension uploaded to production
- [ ] Custom events initialized
- [ ] GitHub App still has access to required repositories
- [ ] Test: Create issue from production ticket
- [ ] Test: GitHub webhook creates note on production ticket
- [ ] Test: User can connect GitHub account

### Rollback Plan

If issues occur:
1. Revert `hubspot-github-hubspot-token` secret to sandbox value
2. Re-upload HubSpot extension pointing to sandbox
3. Investigate logs: `gcloud functions logs read git-spot-api`

## Troubleshooting

### Common Issues

#### "GitHub App not installed"
- Verify the GitHub App is installed on the target organization
- Check the installation ID is stored in Firestore `installations` collection

#### "Missing HubSpot portal context"
- Ensure requests include `portalId` query parameter
- Check CORS isn't blocking the request

#### "Webhook signature mismatch"
- Verify `hubspot-github-webhook-secret` matches GitHub App settings
- Check the webhook URL is receiving raw JSON body

#### Issues not syncing
- Check Cloud Functions logs: `gcloud functions logs read git-spot-api`
- Verify webhook deliveries in GitHub App settings
- Ensure the issue is linked (check `ticket_links` collection)

### Useful Commands

```bash
# View Cloud Function logs
gcloud functions logs read git-spot-api --limit=100

# Check Firestore data
# Use Firebase Console or:
gcloud firestore indexes list

# Test webhook endpoint
curl -X POST https://YOUR_FUNCTION_URL/api/webhooks/github \
  -H "Content-Type: application/json" \
  -H "X-GitHub-Event: ping" \
  -d '{"zen": "test"}'

# Verify secrets are accessible
gcloud secrets versions access latest --secret=hubspot-github-app-id
```

## Development

### Local Backend Development

```bash
cd cloud
npm install

# Start local server (uses functions-framework)
npm start

# Server runs at http://localhost:8080
```

### Local UI Development

```bash
cd hubspot
npm install

# Start HubSpot local dev server
hs project dev

# Opens browser with live reload
```

### Running Tests

```bash
cd cloud
npm test
```

### Code Style

```bash
cd cloud
npm run lint
```

## License

MIT

---

**Built for internal use** | Integrates one GitHub account with one HubSpot portal
