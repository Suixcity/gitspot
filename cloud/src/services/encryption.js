const { KeyManagementServiceClient } = require('@google-cloud/kms');

let kmsClient = null;

// KMS key configuration
const PROJECT_ID = process.env.GCP_PROJECT_ID;
if (!PROJECT_ID) {
  throw new Error(
    'GCP_PROJECT_ID environment variable is required. ' +
    'Set this to your GCP project ID. See README for configuration.'
  );
}
const LOCATION_ID = 'us-central1';
const KEY_RING_ID = 'gitspot-keys';
const KEY_ID = 'token-encryption-key';

/**
 * Get KMS client instance
 * @returns {KeyManagementServiceClient}
 */
function getKmsClient() {
  if (!kmsClient) {
    kmsClient = new KeyManagementServiceClient();
  }
  return kmsClient;
}

/**
 * Get the full resource name for the encryption key
 * @returns {string}
 */
function getKeyName() {
  return `projects/${PROJECT_ID}/locations/${LOCATION_ID}/keyRings/${KEY_RING_ID}/cryptoKeys/${KEY_ID}`;
}

/**
 * Encrypt sensitive data using GCP KMS
 * @param {string} plaintext - The data to encrypt
 * @returns {Promise<string>} Base64-encoded ciphertext with version prefix
 */
async function encrypt(plaintext) {
  if (!plaintext) return null;

  const client = getKmsClient();
  const keyName = getKeyName();

  try {
    // Convert plaintext to buffer
    const plaintextBuffer = Buffer.from(plaintext, 'utf8');

    const [encryptResponse] = await client.encrypt({
      name: keyName,
      plaintext: plaintextBuffer,
    });

    // Prefix with version marker for future key rotation support
    const ciphertext = Buffer.from(encryptResponse.ciphertext).toString('base64');
    return `v1:${ciphertext}`;
  } catch (err) {
    console.error('KMS encryption error:', err.message);
    throw new Error('Failed to encrypt data');
  }
}

/**
 * Decrypt data using GCP KMS
 * @param {string} encryptedData - Base64-encoded ciphertext (with version prefix)
 * @returns {Promise<string>} Decrypted plaintext
 */
async function decrypt(encryptedData) {
  if (!encryptedData) return null;

  // Check for version prefix
  let ciphertext;
  if (encryptedData.startsWith('v1:')) {
    ciphertext = encryptedData.substring(3);
  } else {
    // Legacy unencrypted data - return as-is
    // This allows graceful handling of existing unencrypted tokens
    console.warn('Encountered unencrypted data, returning as-is');
    return encryptedData;
  }

  const client = getKmsClient();
  const keyName = getKeyName();

  try {
    const ciphertextBuffer = Buffer.from(ciphertext, 'base64');

    const [decryptResponse] = await client.decrypt({
      name: keyName,
      ciphertext: ciphertextBuffer,
    });

    return Buffer.from(decryptResponse.plaintext).toString('utf8');
  } catch (err) {
    console.error('KMS decryption error:', err.message);
    throw new Error('Failed to decrypt data');
  }
}

/**
 * Check if data is encrypted (has version prefix)
 * @param {string} data
 * @returns {boolean}
 */
function isEncrypted(data) {
  return data && typeof data === 'string' && data.startsWith('v1:');
}

/**
 * Initialize KMS resources (key ring and key)
 * Run this once during setup
 */
async function initializeKms() {
  const client = getKmsClient();

  // Check if key ring exists, create if not
  const keyRingName = `projects/${PROJECT_ID}/locations/${LOCATION_ID}/keyRings/${KEY_RING_ID}`;

  try {
    await client.getKeyRing({ name: keyRingName });
    console.log('Key ring already exists:', keyRingName);
  } catch (err) {
    if (err.code === 5) { // NOT_FOUND
      console.log('Creating key ring:', keyRingName);
      await client.createKeyRing({
        parent: `projects/${PROJECT_ID}/locations/${LOCATION_ID}`,
        keyRingId: KEY_RING_ID,
      });
    } else {
      throw err;
    }
  }

  // Check if key exists, create if not
  const keyName = getKeyName();

  try {
    await client.getCryptoKey({ name: keyName });
    console.log('Crypto key already exists:', keyName);
  } catch (err) {
    if (err.code === 5) { // NOT_FOUND
      console.log('Creating crypto key:', keyName);
      await client.createCryptoKey({
        parent: keyRingName,
        cryptoKeyId: KEY_ID,
        cryptoKey: {
          purpose: 'ENCRYPT_DECRYPT',
          versionTemplate: {
            algorithm: 'GOOGLE_SYMMETRIC_ENCRYPTION',
            protectionLevel: 'SOFTWARE',
          },
          // Enable automatic key rotation every 90 days
          rotationPeriod: { seconds: 90 * 24 * 60 * 60 },
          nextRotationTime: {
            seconds: Math.floor(Date.now() / 1000) + (90 * 24 * 60 * 60),
          },
        },
      });
    } else {
      throw err;
    }
  }

  console.log('KMS initialization complete');
  return { keyRingName, keyName };
}

module.exports = {
  encrypt,
  decrypt,
  isEncrypted,
  initializeKms,
  getKeyName,
};
