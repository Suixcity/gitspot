const { Firestore } = require('@google-cloud/firestore');
const { encrypt, decrypt } = require('./encryption');

let db = null;

/**
 * Get Firestore instance
 * @returns {Firestore}
 */
function getFirestore() {
  if (db) return db;

  db = new Firestore({
    projectId: process.env.GCP_PROJECT_ID,
  });

  return db;
}

// Collection names
const COLLECTIONS = {
  TICKET_LINKS: 'ticket_links',
  INSTALLATIONS: 'installations',
  COMMENT_SYNC: 'comment_sync',
  SETTINGS: 'settings',
  TEMPLATES: 'issue_templates',
  USER_TOKENS: 'user_tokens',
};

/**
 * Link a GitHub issue to a HubSpot ticket
 * @param {string} ticketId - HubSpot ticket ID
 * @param {Object} issueData - GitHub issue data
 * @param {string} portalId - HubSpot portal ID (optional, for settings lookup)
 */
async function linkIssueToTicket(ticketId, issueData, portalId = 'default') {
  const db = getFirestore();

  // Ensure ticketId is stored as a string for consistent querying
  const ticketIdStr = String(ticketId);

  const docRef = db.collection(COLLECTIONS.TICKET_LINKS).doc(`${ticketIdStr}_${issueData.id}`);

  await docRef.set({
    ticketId: ticketIdStr,
    portalId,
    issueId: issueData.id,
    issueNumber: issueData.number,
    repository: issueData.repository || `${issueData.owner}/${issueData.repo}`,
    owner: issueData.owner,
    repo: issueData.repo,
    title: issueData.title,
    state: issueData.state,
    html_url: issueData.html_url,
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  return docRef.id;
}

/**
 * Unlink a GitHub issue from a HubSpot ticket
 * @param {string} ticketId
 * @param {number} issueId
 */
async function unlinkIssueFromTicket(ticketId, issueId) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.TICKET_LINKS).doc(`${ticketId}_${issueId}`);
  await docRef.delete();
}

/**
 * Get all linked issues for a ticket
 * @param {string} ticketId
 * @returns {Promise<Array>}
 */
async function getLinkedIssues(ticketId) {
  const db = getFirestore();

  // Try both string and number versions to handle legacy data
  const ticketIdStr = String(ticketId);
  const ticketIdNum = parseInt(ticketId, 10);

  console.log(`[getLinkedIssues] Querying ticket_links for ticketId "${ticketIdStr}" (also trying ${ticketIdNum})`);

  // Query with string type (preferred)
  const stringSnapshot = await db
    .collection(COLLECTIONS.TICKET_LINKS)
    .where('ticketId', '==', ticketIdStr)
    .get();

  // If no results with string, try number type for legacy data
  let snapshot = stringSnapshot;
  if (stringSnapshot.empty && !isNaN(ticketIdNum)) {
    console.log(`[getLinkedIssues] No results with string, trying number type`);
    snapshot = await db
      .collection(COLLECTIONS.TICKET_LINKS)
      .where('ticketId', '==', ticketIdNum)
      .get();
  }

  console.log(`[getLinkedIssues] Query returned ${snapshot.docs.length} documents`);

  return snapshot.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
  }));
}

/**
 * Get ticket by linked issue
 * @param {number} issueId
 * @returns {Promise<Object|null>}
 */
async function getTicketByIssue(issueId) {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.TICKET_LINKS)
    .where('issueId', '==', issueId)
    .limit(1)
    .get();

  if (snapshot.empty) return null;
  return {
    id: snapshot.docs[0].id,
    ...snapshot.docs[0].data(),
  };
}

/**
 * Update issue state in link
 * @param {string} ticketId
 * @param {number} issueId
 * @param {Object} updates
 */
async function updateIssueLink(ticketId, issueId, updates) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.TICKET_LINKS).doc(`${ticketId}_${issueId}`);
  await docRef.update({
    ...updates,
    updatedAt: new Date(),
  });
}

/**
 * Store GitHub App installation info
 * @param {Object} installation
 */
async function saveInstallation(installation) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.INSTALLATIONS).doc(String(installation.id));

  await docRef.set({
    installationId: installation.id,
    accountId: installation.account.id,
    accountLogin: installation.account.login,
    accountType: installation.account.type,
    repositorySelection: installation.repository_selection,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/**
 * Get installation by account login
 * @param {string} login
 * @returns {Promise<Object|null>}
 */
async function getInstallationByLogin(login) {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.INSTALLATIONS)
    .where('accountLogin', '==', login)
    .limit(1)
    .get();

  if (snapshot.empty) return null;
  return {
    id: snapshot.docs[0].id,
    ...snapshot.docs[0].data(),
  };
}

/**
 * Get the default/primary installation
 * @returns {Promise<Object|null>}
 */
async function getDefaultInstallation() {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.INSTALLATIONS)
    .limit(1)
    .get();

  if (snapshot.empty) return null;
  return {
    id: snapshot.docs[0].id,
    ...snapshot.docs[0].data(),
  };
}

/**
 * Track synced comments to prevent duplicates
 * @param {string} hubspotNoteId
 * @param {number} githubCommentId
 * @param {string} direction - 'hubspot_to_github' or 'github_to_hubspot'
 */
async function trackCommentSync(hubspotNoteId, githubCommentId, direction) {
  const db = getFirestore();
  const docId = `${hubspotNoteId || 'none'}_${githubCommentId || 'none'}`;
  const docRef = db.collection(COLLECTIONS.COMMENT_SYNC).doc(docId);

  await docRef.set({
    hubspotNoteId,
    githubCommentId,
    direction,
    syncedAt: new Date(),
  });
}

/**
 * Check if a comment has been synced
 * @param {string} hubspotNoteId
 * @param {number} githubCommentId
 * @returns {Promise<boolean>}
 */
async function isCommentSynced(hubspotNoteId, githubCommentId) {
  const db = getFirestore();
  const docId = `${hubspotNoteId || 'none'}_${githubCommentId || 'none'}`;
  const doc = await db.collection(COLLECTIONS.COMMENT_SYNC).doc(docId).get();
  return doc.exists;
}

/**
 * Get synced comment by GitHub comment ID
 * @param {number} githubCommentId
 * @returns {Promise<Object|null>}
 */
async function getSyncedCommentByGitHub(githubCommentId) {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.COMMENT_SYNC)
    .where('githubCommentId', '==', githubCommentId)
    .limit(1)
    .get();

  if (snapshot.empty) return null;
  return snapshot.docs[0].data();
}

/**
 * Save settings for a HubSpot portal
 * @param {string} portalId
 * @param {Object} settings
 */
async function saveSettings(portalId, settings) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.SETTINGS).doc(portalId);

  await docRef.set({
    ...settings,
    updatedAt: new Date(),
  }, { merge: true });
}

/**
 * Get settings for a HubSpot portal
 * @param {string} portalId
 * @returns {Promise<Object>}
 */
async function getSettings(portalId) {
  const db = getFirestore();
  const doc = await db.collection(COLLECTIONS.SETTINGS).doc(portalId).get();

  if (!doc.exists) {
    return {
      commentSyncEnabled: true,
      syncPublicOnly: false,
      defaultRepository: null,
      ticketReferenceFormat: 'TICKET-{id}',
      // Notification preferences: 'both', 'notes', 'events', 'none'
      notificationMode: 'both',
    };
  }

  return doc.data();
}

/**
 * Create a new issue template
 * @param {string} portalId - HubSpot portal ID
 * @param {Object} template - Template data
 * @returns {Promise<Object>}
 */
async function createTemplate(portalId, template) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.TEMPLATES).doc();

  const templateData = {
    id: docRef.id,
    portalId,
    name: template.name,
    title: template.title || '',
    body: template.body || '',
    labels: template.labels || [],
    assignees: template.assignees || [],
    repository: template.repository || '',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  await docRef.set(templateData);
  return templateData;
}

/**
 * Get all templates for a portal
 * @param {string} portalId
 * @returns {Promise<Array>}
 */
async function getTemplates(portalId) {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.TEMPLATES)
    .where('portalId', '==', portalId)
    .get();

  // Sort by name client-side to avoid requiring a composite index
  const templates = snapshot.docs.map((doc) => doc.data());
  return templates.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

/**
 * Get a single template by ID
 * @param {string} templateId
 * @returns {Promise<Object|null>}
 */
async function getTemplate(templateId) {
  const db = getFirestore();
  const doc = await db.collection(COLLECTIONS.TEMPLATES).doc(templateId).get();

  if (!doc.exists) return null;
  return doc.data();
}

/**
 * Update a template
 * @param {string} templateId
 * @param {Object} updates
 * @returns {Promise<Object>}
 */
async function updateTemplate(templateId, updates) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.TEMPLATES).doc(templateId);

  const updateData = {
    ...updates,
    updatedAt: new Date(),
  };

  // Remove fields that shouldn't be updated
  delete updateData.id;
  delete updateData.portalId;
  delete updateData.createdAt;

  await docRef.update(updateData);

  const updated = await docRef.get();
  return updated.data();
}

/**
 * Delete a template
 * @param {string} templateId
 * @returns {Promise<void>}
 */
async function deleteTemplate(templateId) {
  const db = getFirestore();
  await db.collection(COLLECTIONS.TEMPLATES).doc(templateId).delete();
}

/**
 * Save a GitHub user token for a HubSpot portal/user
 * Encrypts the access token using GCP KMS before storage
 * @param {string} portalId - HubSpot portal ID
 * @param {string} hubspotUserId - HubSpot user ID
 * @param {Object} tokenData - GitHub token data
 */
async function saveUserToken(portalId, hubspotUserId, tokenData) {
  const db = getFirestore();
  const docRef = db.collection(COLLECTIONS.USER_TOKENS).doc(`${portalId}_${hubspotUserId}`);

  // Encrypt the access token before storing
  const encryptedToken = await encrypt(tokenData.access_token);

  await docRef.set({
    portalId,
    hubspotUserId,
    githubLogin: tokenData.login,
    githubId: tokenData.id,
    accessToken: encryptedToken,
    tokenType: tokenData.token_type || 'bearer',
    scope: tokenData.scope,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/**
 * Get a GitHub user token for a HubSpot portal/user
 * Decrypts the access token using GCP KMS
 * @param {string} portalId
 * @param {string} hubspotUserId
 * @returns {Promise<Object|null>}
 */
async function getUserToken(portalId, hubspotUserId) {
  const db = getFirestore();
  const doc = await db.collection(COLLECTIONS.USER_TOKENS).doc(`${portalId}_${hubspotUserId}`).get();

  if (!doc.exists) return null;

  const data = doc.data();

  // Decrypt the access token if it's encrypted
  if (data.accessToken) {
    data.accessToken = await decrypt(data.accessToken);
  }

  return data;
}

/**
 * Get any user token for a portal (fallback when no specific user token)
 * Decrypts the access token using GCP KMS
 * @param {string} portalId
 * @returns {Promise<Object|null>}
 */
async function getAnyPortalUserToken(portalId) {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.USER_TOKENS)
    .where('portalId', '==', portalId)
    .limit(1)
    .get();

  if (snapshot.empty) return null;

  const data = snapshot.docs[0].data();

  // Decrypt the access token if it's encrypted
  if (data.accessToken) {
    data.accessToken = await decrypt(data.accessToken);
  }

  return data;
}

/**
 * Delete a user token
 * @param {string} portalId
 * @param {string} hubspotUserId
 */
async function deleteUserToken(portalId, hubspotUserId) {
  const db = getFirestore();
  await db.collection(COLLECTIONS.USER_TOKENS).doc(`${portalId}_${hubspotUserId}`).delete();
}

/**
 * Get all connected GitHub users for a portal
 * @param {string} portalId
 * @returns {Promise<Array>}
 */
async function getPortalGitHubUsers(portalId) {
  const db = getFirestore();
  const snapshot = await db
    .collection(COLLECTIONS.USER_TOKENS)
    .where('portalId', '==', portalId)
    .get();

  return snapshot.docs.map((doc) => ({
    hubspotUserId: doc.data().hubspotUserId,
    githubLogin: doc.data().githubLogin,
    connectedAt: doc.data().createdAt,
  }));
}

module.exports = {
  getFirestore,
  COLLECTIONS,
  linkIssueToTicket,
  unlinkIssueFromTicket,
  getLinkedIssues,
  getTicketByIssue,
  updateIssueLink,
  saveInstallation,
  getInstallationByLogin,
  getDefaultInstallation,
  trackCommentSync,
  isCommentSynced,
  getSyncedCommentByGitHub,
  saveSettings,
  getSettings,
  createTemplate,
  getTemplates,
  getTemplate,
  updateTemplate,
  deleteTemplate,
  saveUserToken,
  getUserToken,
  getAnyPortalUserToken,
  deleteUserToken,
  getPortalGitHubUsers,
};
