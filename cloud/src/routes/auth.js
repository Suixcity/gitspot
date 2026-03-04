const express = require('express');
const router = express.Router();

const firestore = require('../services/firestore');
const github = require('../services/github');
const hubspot = require('../services/hubspot');
const { getSecrets } = require('../services/secrets');
const { initializeKms, getKeyName } = require('../services/encryption');

/**
 * Escape HTML special characters to prevent XSS
 * @param {string} str - String to escape
 * @returns {string} Escaped string
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

/**
 * GET /api/auth/status
 * Check if GitHub App is installed and configured
 */
router.get('/status', async (req, res, next) => {
  try {
    const installation = await firestore.getDefaultInstallation();

    if (!installation) {
      return res.json({
        configured: false,
        message: 'GitHub App not installed',
      });
    }

    res.json({
      configured: true,
      installation: {
        accountLogin: installation.accountLogin,
        accountType: installation.accountType,
        installedAt: installation.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/install-url
 * Get the GitHub App installation URL
 */
router.get('/install-url', async (req, res) => {
  const appSlug = process.env.GITHUB_APP_SLUG;
  if (!appSlug) {
    return res.status(500).json({
      error: 'GITHUB_APP_SLUG environment variable is not set. See README for configuration.'
    });
  }
  const installUrl = `https://github.com/apps/${appSlug}/installations/new`;

  res.json({ url: installUrl });
});

/**
 * POST /api/auth/callback
 * Handle GitHub App installation callback
 * This is called after user installs the GitHub App
 */
router.post('/callback', async (req, res, next) => {
  try {
    const { installation_id, setup_action } = req.body;

    if (setup_action === 'install') {
      // The installation webhook will handle saving the installation
      console.log(`GitHub App installation initiated: ${installation_id}`);
    }

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/settings
 * Get GitSpot settings for the portal
 */
router.get('/settings', async (req, res, next) => {
  try {
    // Support both header and query param (hubspot.fetch doesn't support custom headers)
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';
    const settings = await firestore.getSettings(portalId);
    res.json({ settings });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/auth/settings
 * Update GitSpot settings
 */
router.put('/settings', async (req, res, next) => {
  try {
    // Support both header and query param (hubspot.fetch doesn't support custom headers)
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';
    const {
      commentSyncEnabled,
      syncPublicOnly,
      defaultRepository,
      defaultProject,
      ticketReferenceFormat,
      savedProjects,
      cachedRepoMetadata,
      notificationMode,
    } = req.body;

    // Get existing settings to preserve fields not being explicitly updated
    const existingSettings = await firestore.getSettings(portalId) || {};

    const settings = {
      ...existingSettings,
      commentSyncEnabled: commentSyncEnabled !== undefined ? commentSyncEnabled : existingSettings.commentSyncEnabled,
      syncPublicOnly: syncPublicOnly !== undefined ? syncPublicOnly : existingSettings.syncPublicOnly,
      defaultRepository: defaultRepository !== undefined ? defaultRepository : existingSettings.defaultRepository,
      defaultProject: defaultProject !== undefined ? defaultProject : existingSettings.defaultProject,
      ticketReferenceFormat: ticketReferenceFormat !== undefined ? ticketReferenceFormat : existingSettings.ticketReferenceFormat,
      savedProjects: savedProjects !== undefined ? savedProjects : (existingSettings.savedProjects || []),
      cachedRepoMetadata: cachedRepoMetadata !== undefined ? cachedRepoMetadata : existingSettings.cachedRepoMetadata,
      notificationMode: notificationMode !== undefined ? notificationMode : existingSettings.notificationMode,
    };

    // If a default repository is set, fetch and cache its metadata
    if (defaultRepository) {
      try {
        const installation = await firestore.getDefaultInstallation();
        if (installation) {
          const [owner, repo] = defaultRepository.split('/');
          const [labels, assignees, milestones, projects, templates, allRepos] = await Promise.all([
            github.getRepoLabels(installation.installationId, owner, repo),
            github.getRepoCollaborators(installation.installationId, owner, repo),
            github.getRepoMilestones(installation.installationId, owner, repo),
            github.getRepoProjects(installation.installationId, owner, repo),
            github.getIssueTemplates(installation.installationId, owner, repo).catch(() => []),
            github.getInstallationRepositories(installation.installationId).catch(() => []),
          ]);

          settings.cachedRepoMetadata = {
            repository: defaultRepository,
            labels: labels || [],
            assignees: assignees || [],
            milestones: milestones || [],
            projects: projects || [],
            templates: templates || [],
            cachedAt: new Date().toISOString(),
          };

          // Also cache the list of all repositories
          settings.cachedRepositories = (allRepos || []).map((r) => ({
            id: r.id,
            name: r.name,
            full_name: r.full_name,
            owner: r.owner?.login,
          }));
        }
      } catch (metadataErr) {
        console.error('Failed to cache repo metadata:', metadataErr.message);
        // Don't fail the settings save if metadata caching fails
      }
    } else {
      // Clear cached metadata if no default repo
      settings.cachedRepoMetadata = null;
    }

    await firestore.saveSettings(portalId, settings);

    res.json({ success: true, settings });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/github/authorize
 * Start GitHub OAuth flow - returns URL to redirect user to
 */
router.get('/github/authorize', async (req, res, next) => {
  try {
    const { portalId, userId, returnUrl } = req.query;

    if (!portalId || !userId) {
      return res.status(400).json({
        error: 'Missing portalId or userId',
        code: 'MISSING_PARAMS',
      });
    }

    const secrets = await getSecrets();
    const clientId = secrets['hubspot-github-oauth-client-id'];

    if (!clientId) {
      return res.status(500).json({
        error: 'GitHub OAuth not configured. Add hubspot-github-oauth-client-id to secrets.',
        code: 'OAUTH_NOT_CONFIGURED',
      });
    }

    // State parameter to prevent CSRF and pass context back
    const state = Buffer.from(JSON.stringify({
      portalId,
      userId,
      returnUrl: returnUrl || '',
      timestamp: Date.now(),
    })).toString('base64');

    // Request scopes for accessing user projects and organization membership
    const scopes = ['read:user', 'read:org', 'project', 'repo'];

    const authUrl = new URL('https://github.com/login/oauth/authorize');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('scope', scopes.join(' '));
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('allow_signup', 'false');

    res.json({ url: authUrl.toString() });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/github/callback
 * Handle GitHub OAuth callback
 */
router.get('/github/callback', async (req, res, next) => {
  try {
    const { code, state } = req.query;

    if (!code || !state) {
      return res.status(400).send('Missing code or state parameter');
    }

    // Decode state
    let stateData;
    try {
      stateData = JSON.parse(Buffer.from(state, 'base64').toString());
    } catch (e) {
      return res.status(400).send('Invalid state parameter');
    }

    const { portalId, userId, returnUrl } = stateData;

    // Check state is not too old (10 minute expiry)
    if (Date.now() - stateData.timestamp > 10 * 60 * 1000) {
      return res.status(400).send('Authorization request expired. Please try again.');
    }

    const secrets = await getSecrets();
    const clientId = secrets['hubspot-github-oauth-client-id'];
    const clientSecret = secrets['hubspot-github-oauth-client-secret'];

    if (!clientId || !clientSecret) {
      return res.status(500).send('GitHub OAuth not configured');
    }

    // Exchange code for access token
    const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
      }),
    });

    const tokenData = await tokenResponse.json();

    if (tokenData.error) {
      console.error('GitHub OAuth error:', tokenData);
      return res.status(400).send(`GitHub OAuth error: ${tokenData.error_description || tokenData.error}`);
    }

    // Get user info from GitHub
    const userResponse = await fetch('https://api.github.com/user', {
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`,
        'Accept': 'application/vnd.github+json',
        'User-Agent': 'GitSpot-App',
      },
    });

    const userData = await userResponse.json();

    // Save token to Firestore
    await firestore.saveUserToken(portalId, userId, {
      access_token: tokenData.access_token,
      token_type: tokenData.token_type,
      scope: tokenData.scope,
      login: userData.login,
      id: userData.id,
    });

    console.log(`GitHub user ${userData.login} connected for portal ${portalId}, user ${userId}`);

    // Escape user data to prevent XSS
    const safeLogin = escapeHtml(userData.login);

    // Return success page that closes the popup
    const successHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <title>GitHub Connected</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; background: #f6f8fa; }
            .container { text-align: center; padding: 40px; background: white; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
            .success { color: #22863a; font-size: 48px; }
            h1 { margin: 16px 0 8px; color: #24292e; }
            p { color: #586069; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="success">&#10003;</div>
            <h1>GitHub Connected!</h1>
            <p>Connected as <strong>${safeLogin}</strong></p>
            <p>You can close this window.</p>
          </div>
          <script>
            // Notify parent window and close
            if (window.opener) {
              window.opener.postMessage({ type: 'github-oauth-success', login: ${JSON.stringify(safeLogin)} }, '*');
              setTimeout(function() { window.close(); }, 2000);
            }
          </script>
        </body>
      </html>
    `;

    res.send(successHtml);
  } catch (err) {
    console.error('GitHub OAuth callback error:', err);
    next(err);
  }
});

/**
 * GET /api/auth/github/status
 * Check if user has connected their GitHub account
 */
router.get('/github/status', async (req, res, next) => {
  try {
    const { portalId, userId } = req.query;

    if (!portalId) {
      return res.status(400).json({ error: 'Missing portalId' });
    }

    // Check for specific user's token
    if (userId) {
      const token = await firestore.getUserToken(portalId, userId);
      if (token) {
        return res.json({
          connected: true,
          githubLogin: token.githubLogin,
          connectedAt: token.createdAt,
        });
      }
    }

    // Check if any user in the portal has connected
    const anyToken = await firestore.getAnyPortalUserToken(portalId);
    if (anyToken) {
      return res.json({
        connected: true,
        githubLogin: anyToken.githubLogin,
        connectedAt: anyToken.createdAt,
        isShared: !userId || anyToken.hubspotUserId !== userId,
      });
    }

    res.json({ connected: false });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/auth/github/disconnect
 * Disconnect GitHub account
 */
router.delete('/github/disconnect', async (req, res, next) => {
  try {
    const { portalId, userId } = req.query;

    if (!portalId || !userId) {
      return res.status(400).json({ error: 'Missing portalId or userId' });
    }

    await firestore.deleteUserToken(portalId, userId);

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/github/users
 * Get all GitHub users connected to a portal
 */
router.get('/github/users', async (req, res, next) => {
  try {
    const { portalId } = req.query;

    if (!portalId) {
      return res.status(400).json({ error: 'Missing portalId' });
    }

    const users = await firestore.getPortalGitHubUsers(portalId);

    res.json({ users });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/auth/events/initialize
 * Initialize custom event definitions in HubSpot
 * Call this once during setup to create the event schemas
 */
router.post('/events/initialize', async (req, res, next) => {
  try {
    const results = await hubspot.initializeCustomEvents();
    res.json({
      success: true,
      message: 'Custom event definitions created/verified',
      results,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/auth/kms/initialize
 * Initialize KMS key ring and encryption key
 * Call this once during initial setup
 */
router.post('/kms/initialize', async (req, res, next) => {
  try {
    await initializeKms();
    res.json({
      success: true,
      message: 'KMS resources initialized',
      keyName: getKeyName(),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/auth/events/definitions
 * Get all custom event definitions from HubSpot
 */
router.get('/events/definitions', async (req, res, next) => {
  try {
    const definitions = await hubspot.getCustomEventDefinitions();

    // Filter to only Git-Spot events
    const gitspotEvents = definitions.filter((d) =>
      d.name && d.name.startsWith('pe_gitspot_')
    );

    res.json({
      total: definitions.length,
      gitspotEvents: gitspotEvents,
      eventTypes: hubspot.CUSTOM_EVENT_TYPES,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
