/**
 * Migration script to encrypt existing GitHub OAuth tokens
 * Run this once after deploying the KMS encryption feature
 *
 * Usage: node scripts/migrate-tokens.js
 */

const { Firestore } = require('@google-cloud/firestore');
const { encrypt, isEncrypted, initializeKms } = require('../src/services/encryption');

const COLLECTIONS = {
  USER_TOKENS: 'user_tokens',
};

async function migrateTokens() {
  console.log('Starting token encryption migration...\n');

  // Initialize KMS (creates key ring and key if they don't exist)
  console.log('1. Initializing KMS resources...');
  try {
    await initializeKms();
    console.log('   KMS initialized successfully.\n');
  } catch (err) {
    console.error('   Failed to initialize KMS:', err.message);
    console.error('   Make sure you have the Cloud KMS Admin role.');
    process.exit(1);
  }

  // Connect to Firestore
  console.log('2. Connecting to Firestore...');
  const projectId = process.env.GCP_PROJECT_ID;
  if (!projectId) {
    throw new Error(
      'GCP_PROJECT_ID environment variable is required. ' +
      'Set this to your GCP project ID. See README for configuration.'
    );
  }
  const db = new Firestore({ projectId });
  console.log('   Connected.\n');

  // Get all user tokens
  console.log('3. Fetching existing tokens...');
  const snapshot = await db.collection(COLLECTIONS.USER_TOKENS).get();
  console.log(`   Found ${snapshot.docs.length} token(s).\n`);

  if (snapshot.empty) {
    console.log('No tokens to migrate. Done!');
    return;
  }

  // Migrate each token
  console.log('4. Migrating tokens...');
  let migrated = 0;
  let skipped = 0;
  let errors = 0;

  for (const doc of snapshot.docs) {
    const data = doc.data();
    const tokenId = doc.id;

    // Check if already encrypted
    if (isEncrypted(data.accessToken)) {
      console.log(`   [SKIP] ${tokenId} - already encrypted`);
      skipped++;
      continue;
    }

    // Check if token exists
    if (!data.accessToken) {
      console.log(`   [SKIP] ${tokenId} - no access token`);
      skipped++;
      continue;
    }

    try {
      // Encrypt the token
      const encryptedToken = await encrypt(data.accessToken);

      // Update the document
      await doc.ref.update({
        accessToken: encryptedToken,
        updatedAt: new Date(),
        _migrated: true,
        _migratedAt: new Date(),
      });

      console.log(`   [OK] ${tokenId} - encrypted (${data.githubLogin})`);
      migrated++;
    } catch (err) {
      console.error(`   [ERROR] ${tokenId} - ${err.message}`);
      errors++;
    }
  }

  // Summary
  console.log('\n--- Migration Summary ---');
  console.log(`Total tokens: ${snapshot.docs.length}`);
  console.log(`Migrated: ${migrated}`);
  console.log(`Skipped: ${skipped}`);
  console.log(`Errors: ${errors}`);

  if (errors > 0) {
    console.log('\nSome tokens failed to migrate. Please investigate and retry.');
    process.exit(1);
  }

  console.log('\nMigration complete!');
}

// Run migration
migrateTokens().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
