const { SecretManagerServiceClient } = require('@google-cloud/secret-manager');

const PROJECT_ID = process.env.GCP_PROJECT_ID;
if (!PROJECT_ID) {
  throw new Error(
    'GCP_PROJECT_ID environment variable is required. ' +
    'Set this to your GCP project ID. See README for configuration.'
  );
}

// Secret Manager client (initialized once)
const secretClient = new SecretManagerServiceClient();

// Cache for secrets (avoid fetching on every request)
let secretsCache = null;
let secretsCacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// Secret names with our project-specific prefix
const SECRET_NAMES = [
  'hubspot-github-app-id',
  'hubspot-github-private-key',
  'hubspot-github-webhook-secret',
  'hubspot-github-hubspot-token',
  'hubspot-github-oauth-client-id',
  'hubspot-github-oauth-client-secret',
];

/**
 * Fetches all secrets from GCP Secret Manager
 * @returns {Promise<Object>} Map of secret names to values
 */
async function getSecrets() {
  const now = Date.now();

  // Return cached secrets if still valid
  if (secretsCache && (now - secretsCacheTime) < CACHE_TTL) {
    return secretsCache;
  }

  const secrets = {};

  for (const name of SECRET_NAMES) {
    try {
      const [version] = await secretClient.accessSecretVersion({
        name: `projects/${PROJECT_ID}/secrets/${name}/versions/latest`,
      });
      secrets[name] = version.payload.data.toString();
    } catch (error) {
      console.error(`Failed to fetch secret ${name}:`, error.message);
      // Fall back to environment variable if secret not found
      const envName = name.toUpperCase().replace(/-/g, '_');
      secrets[name] = process.env[envName];
    }
  }

  secretsCache = secrets;
  secretsCacheTime = now;

  return secrets;
}

/**
 * Get a specific secret by name
 * @param {string} name - Secret name (e.g., 'hubspot-github-app-id')
 * @returns {Promise<string>}
 */
async function getSecret(name) {
  const secrets = await getSecrets();
  return secrets[name];
}

/**
 * Clear the secrets cache (useful for testing or forced refresh)
 */
function clearSecretsCache() {
  secretsCache = null;
  secretsCacheTime = 0;
}

module.exports = {
  getSecrets,
  getSecret,
  clearSecretsCache,
};
