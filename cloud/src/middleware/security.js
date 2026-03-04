const crypto = require('crypto');
const { getSecrets } = require('../services/secrets');

/**
 * Verify GitHub webhook signature
 * GitHub sends a HMAC-SHA256 signature in the X-Hub-Signature-256 header
 */
async function verifyGitHubWebhook(req, res, next) {
  const signature = req.headers['x-hub-signature-256'];
  const event = req.headers['x-github-event'];

  // Skip verification for non-webhook requests
  if (!event) {
    return next();
  }

  if (!signature) {
    console.warn('GitHub webhook missing signature');
    return res.status(401).json({
      error: 'Missing webhook signature',
      code: 'MISSING_SIGNATURE',
    });
  }

  try {
    const secrets = await getSecrets();
    const webhookSecret = secrets['hubspot-github-webhook-secret'];

    if (!webhookSecret) {
      console.error('GitHub webhook secret not configured');
      return res.status(500).json({
        error: 'Webhook verification not configured',
        code: 'CONFIG_ERROR',
      });
    }

    // Get raw body for signature verification
    const payload = JSON.stringify(req.body);
    const expectedSignature = 'sha256=' + crypto
      .createHmac('sha256', webhookSecret)
      .update(payload)
      .digest('hex');

    // Use timing-safe comparison to prevent timing attacks
    const signatureBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (signatureBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) {
      console.warn('GitHub webhook signature mismatch');
      return res.status(401).json({
        error: 'Invalid webhook signature',
        code: 'INVALID_SIGNATURE',
      });
    }

    next();
  } catch (err) {
    console.error('Error verifying GitHub webhook:', err);
    return res.status(500).json({
      error: 'Webhook verification failed',
      code: 'VERIFICATION_ERROR',
    });
  }
}

/**
 * Verify HubSpot webhook signature
 * HubSpot sends a signature in the X-HubSpot-Signature-v3 header
 * Uses HMAC-SHA256 with the client secret
 */
async function verifyHubSpotWebhook(req, res, next) {
  const signatureHeader = req.headers['x-hubspot-signature-v3'];
  const timestamp = req.headers['x-hubspot-request-timestamp'];

  // If no signature headers, this might not be a webhook request
  if (!signatureHeader || !timestamp) {
    console.warn('HubSpot webhook missing signature headers');
    return res.status(401).json({
      error: 'Missing webhook signature',
      code: 'MISSING_SIGNATURE',
    });
  }

  // Check timestamp to prevent replay attacks (within 5 minutes)
  const timestampMs = parseInt(timestamp, 10);
  const now = Date.now();
  const fiveMinutes = 5 * 60 * 1000;

  if (isNaN(timestampMs) || Math.abs(now - timestampMs) > fiveMinutes) {
    console.warn('HubSpot webhook timestamp out of range');
    return res.status(401).json({
      error: 'Webhook timestamp expired',
      code: 'TIMESTAMP_EXPIRED',
    });
  }

  try {
    const secrets = await getSecrets();
    const clientSecret = secrets['hubspot-client-secret'];

    if (!clientSecret) {
      console.error('HubSpot client secret not configured');
      return res.status(500).json({
        error: 'Webhook verification not configured',
        code: 'CONFIG_ERROR',
      });
    }

    // Build the signature source string
    // Format: HTTP method + URL + request body + timestamp
    const requestUrl = `https://${req.headers.host}${req.originalUrl}`;
    const payload = JSON.stringify(req.body);
    const sourceString = `${req.method}${requestUrl}${payload}${timestamp}`;

    // Generate expected signature using HMAC-SHA256
    const expectedSignature = crypto
      .createHmac('sha256', clientSecret)
      .update(sourceString)
      .digest('base64');

    // Use timing-safe comparison
    const signatureBuffer = Buffer.from(signatureHeader);
    const expectedBuffer = Buffer.from(expectedSignature);

    if (signatureBuffer.length !== expectedBuffer.length ||
        !crypto.timingSafeEqual(signatureBuffer, expectedBuffer)) {
      console.warn('HubSpot webhook signature mismatch');
      return res.status(401).json({
        error: 'Invalid webhook signature',
        code: 'INVALID_SIGNATURE',
      });
    }

    next();
  } catch (err) {
    console.error('Error verifying HubSpot webhook:', err);
    return res.status(500).json({
      error: 'Webhook verification failed',
      code: 'VERIFICATION_ERROR',
    });
  }
}

/**
 * Verify HubSpot request origin
 * HubSpot UI extensions send portal ID and user ID in headers or query params
 * This middleware validates that requests come from legitimate HubSpot contexts
 */
function verifyHubSpotRequest(req, res, next) {
  // Skip for webhook endpoints
  if (req.path.startsWith('/api/webhooks')) {
    return next();
  }

  // Skip for health check
  if (req.path === '/health') {
    return next();
  }

  // Skip for OAuth callback (browser redirect)
  if (req.path === '/api/auth/github/callback') {
    return next();
  }

  // Skip for install URL (public endpoint)
  if (req.path === '/api/auth/install-url') {
    return next();
  }

  // Skip for status check (needed before installation)
  if (req.path === '/api/auth/status') {
    return next();
  }

  // Check for HubSpot context identifiers
  const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'];

  // For most endpoints, require portal ID to ensure request is from HubSpot context
  if (!portalId) {
    // Check if this is a GET request to a public endpoint
    const publicGetEndpoints = [
      '/api/auth/install-url',
      '/api/auth/status',
    ];

    if (req.method === 'GET' && publicGetEndpoints.includes(req.path)) {
      return next();
    }

    console.warn(`Request missing portalId: ${req.method} ${req.path}`);
    return res.status(400).json({
      error: 'Missing HubSpot portal context',
      code: 'MISSING_PORTAL_ID',
    });
  }

  // Validate portalId format (should be numeric)
  if (portalId !== 'default' && !/^\d+$/.test(portalId)) {
    console.warn(`Invalid portalId format: ${portalId}`);
    return res.status(400).json({
      error: 'Invalid portal ID format',
      code: 'INVALID_PORTAL_ID',
    });
  }

  next();
}

/**
 * Sanitize user input to prevent injection attacks
 * Basic validation for common parameters
 */
function sanitizeInput(req, res, next) {
  // Sanitize common path parameters
  if (req.params.owner) {
    // GitHub owner/org names: alphanumeric with hyphens, max 39 chars
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/.test(req.params.owner)) {
      return res.status(400).json({
        error: 'Invalid owner parameter',
        code: 'INVALID_PARAM',
      });
    }
  }

  if (req.params.repo) {
    // GitHub repo names: alphanumeric with hyphens, underscores, dots, max 100 chars
    if (!/^[a-zA-Z0-9._-]{1,100}$/.test(req.params.repo)) {
      return res.status(400).json({
        error: 'Invalid repository parameter',
        code: 'INVALID_PARAM',
      });
    }
  }

  if (req.params.ticketId) {
    // HubSpot ticket IDs are numeric
    if (!/^\d+$/.test(req.params.ticketId)) {
      return res.status(400).json({
        error: 'Invalid ticket ID parameter',
        code: 'INVALID_PARAM',
      });
    }
  }

  if (req.params.issueNumber) {
    // GitHub issue numbers are numeric
    if (!/^\d+$/.test(req.params.issueNumber)) {
      return res.status(400).json({
        error: 'Invalid issue number parameter',
        code: 'INVALID_PARAM',
      });
    }
  }

  next();
}

module.exports = {
  verifyGitHubWebhook,
  verifyHubSpotWebhook,
  verifyHubSpotRequest,
  sanitizeInput,
};
