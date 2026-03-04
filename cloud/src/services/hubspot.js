const hubspot = require('@hubspot/api-client');
const { getSecrets } = require('./secrets');

let hubspotClient = null;
let hubspotToken = null;

/**
 * Get HubSpot API client instance
 * @returns {Promise<hubspot.Client>}
 */
async function getHubSpotClient() {
  const secrets = await getSecrets();
  const accessToken = secrets['hubspot-github-hubspot-token'];

  if (!accessToken) {
    throw new Error('HubSpot access token not configured in Secret Manager');
  }

  // Check if token has changed (cache invalidation)
  if (hubspotClient && hubspotToken === accessToken) {
    return hubspotClient;
  }

  hubspotClient = new hubspot.Client({ accessToken });
  hubspotToken = accessToken;
  return hubspotClient;
}

/**
 * Get a ticket by ID
 * @param {string} ticketId
 * @returns {Promise<Object>}
 */
async function getTicket(ticketId) {
  const client = await getHubSpotClient();
  const ticket = await client.crm.tickets.basicApi.getById(ticketId, [
    'subject',
    'content',
    'hs_ticket_priority',
    'hs_pipeline_stage',
    'createdate',
  ]);
  return ticket;
}

/**
 * Get ticket associations (contacts, companies)
 * @param {string} ticketId
 * @returns {Promise<Object>}
 */
async function getTicketAssociations(ticketId) {
  const client = await getHubSpotClient();

  const [contacts, companies] = await Promise.all([
    client.crm.tickets.associationsApi
      .getAll(ticketId, 'contacts')
      .catch(() => ({ results: [] })),
    client.crm.tickets.associationsApi
      .getAll(ticketId, 'companies')
      .catch(() => ({ results: [] })),
  ]);

  return {
    contacts: contacts.results || [],
    companies: companies.results || [],
  };
}

/**
 * Format a Git-Spot note with consistent styling
 * @param {string} action - Short action description (e.g., "Issue Created", "Issue Closed")
 * @param {Object} options - Formatting options
 * @param {string} options.issueNumber - GitHub issue number
 * @param {string} options.issueTitle - GitHub issue title
 * @param {string} options.issueUrl - GitHub issue URL
 * @param {string} options.repository - Repository name (owner/repo)
 * @param {string} options.details - Additional details to include
 * @param {string} options.author - Author username (for comments/commits)
 * @returns {string} Formatted note content
 */
function formatGitSpotNote(action, options = {}) {
  const { issueNumber, issueTitle, issueUrl, repository, details, author } = options;

  // Use HTML for proper bold formatting in HubSpot
  // Header on first line, action on second line
  let note = `<strong>Git-Spot internal only note<br>${action}</strong><br><br>`;

  // Build the main content line
  if (issueNumber) {
    if (issueTitle && issueUrl) {
      note += `GitHub Issue <a href="${issueUrl}">#${issueNumber}: ${issueTitle}</a>`;
    } else if (issueUrl) {
      note += `GitHub Issue <a href="${issueUrl}">#${issueNumber}</a>`;
    } else {
      note += `GitHub Issue #${issueNumber}`;
    }

    if (repository) {
      note += ` in ${repository}`;
    }

    note += '<br>';
  }

  // Add author if provided
  if (author) {
    note += `<br>By: @${author}<br>`;
  }

  // Add additional details if provided
  if (details) {
    note += `<br><hr><br>${details}`;
  }

  return note;
}

/**
 * Create a note (engagement) on a ticket
 * @param {string} ticketId
 * @param {string} content - Note content
 * @returns {Promise<Object>}
 */
async function createTicketNote(ticketId, content) {
  const client = await getHubSpotClient();

  // Create engagement note
  const noteResponse = await client.crm.objects.notes.basicApi.create({
    properties: {
      hs_timestamp: new Date().toISOString(),
      hs_note_body: content,
    },
    associations: [
      {
        to: { id: ticketId },
        types: [
          {
            associationCategory: 'HUBSPOT_DEFINED',
            associationTypeId: 18, // Note to ticket association
          },
        ],
      },
    ],
  });

  return noteResponse;
}

/**
 * Get notes for a ticket
 * @param {string} ticketId
 * @returns {Promise<Array>}
 */
async function getTicketNotes(ticketId) {
  const client = await getHubSpotClient();

  // Get associated notes
  const associations = await client.crm.tickets.associationsApi
    .getAll(ticketId, 'notes')
    .catch(() => ({ results: [] }));

  if (!associations.results || associations.results.length === 0) {
    return [];
  }

  // Get note details
  const noteIds = associations.results.map((a) => a.id);
  const notesResponse = await client.crm.objects.notes.batchApi.read({
    inputs: noteIds.map((id) => ({ id })),
    properties: ['hs_note_body', 'hs_timestamp', 'hs_created_by'],
  });

  return notesResponse.results || [];
}

/**
 * Search tickets by property value
 * @param {string} propertyName
 * @param {string} value
 * @returns {Promise<Array>}
 */
async function searchTickets(propertyName, value) {
  const client = await getHubSpotClient();

  const response = await client.crm.tickets.searchApi.doSearch({
    filterGroups: [
      {
        filters: [
          {
            propertyName,
            operator: 'CONTAINS_TOKEN',
            value,
          },
        ],
      },
    ],
    properties: ['subject', 'content', 'hs_ticket_priority'],
    limit: 10,
  });

  return response.results || [];
}

/**
 * Update ticket properties
 * @param {string} ticketId
 * @param {Object} properties
 * @returns {Promise<Object>}
 */
async function updateTicket(ticketId, properties) {
  const client = await getHubSpotClient();
  const response = await client.crm.tickets.basicApi.update(ticketId, { properties });
  return response;
}

/**
 * Create a timeline event for a ticket
 * @param {string} ticketId
 * @param {Object} eventData
 * @returns {Promise<Object>}
 */
async function createTimelineEvent(ticketId, eventData) {
  // Note: Timeline events require an event template to be created first
  // This is a simplified version - in production you'd use the timeline events API
  // For now, we'll create a note as a workaround

  const content = formatTimelineEventAsNote(eventData);
  return createTicketNote(ticketId, content);
}

/**
 * Format a timeline event as a note (fallback)
 * @param {Object} eventData
 * @returns {string}
 */
function formatTimelineEventAsNote(eventData) {
  const { type, title, details, url } = eventData;

  let content = `<strong>Git-Spot internal only note<br>${type}</strong><br><br>`;
  content += `${title}<br><br>`;

  if (details) {
    content += `${details}<br><br>`;
  }

  if (url) {
    content += `<a href="${url}">View on GitHub</a>`;
  }

  return content;
}

/**
 * Get attachments for a ticket
 * Attachments in HubSpot are stored on engagements (notes, emails, etc.) associated with the ticket
 * @param {string} ticketId
 * @returns {Promise<Array>}
 */
async function getTicketAttachments(ticketId) {
  const client = await getHubSpotClient();
  const attachments = [];
  const seenFileIds = new Set();

  try {
    // Method 1: Get files directly associated with the ticket via CRM associations
    try {
      const ticketResponse = await client.apiRequest({
        method: 'GET',
        path: `/crm/v3/objects/tickets/${ticketId}`,
        qs: { associations: 'files' },
      });
      const ticketData = await ticketResponse.json();
      console.log(`Ticket associations:`, JSON.stringify(ticketData.associations || {}).substring(0, 500));

      const fileAssociations = ticketData.associations?.files?.results || [];
      console.log(`Found ${fileAssociations.length} file associations on ticket`);

      for (const fileAssoc of fileAssociations) {
        const fileId = fileAssoc.id;
        if (seenFileIds.has(fileId)) continue;
        seenFileIds.add(fileId);

        try {
          const fileResponse = await client.apiRequest({
            method: 'GET',
            path: `/files/v3/files/${fileId}`,
          });
          const fileInfo = await fileResponse.json();

          const signedUrlResponse = await client.apiRequest({
            method: 'GET',
            path: `/files/v3/files/${fileId}/signed-url`,
          });
          const signedUrlData = await signedUrlResponse.json();

          attachments.push({
            id: fileId,
            name: fileInfo.name,
            size: fileInfo.size,
            type: fileInfo.type || fileInfo.extension,
            extension: fileInfo.extension,
            url: signedUrlData.url,
            expiresAt: signedUrlData.expiresAt,
            source: 'ticket_association',
          });
        } catch (fileErr) {
          console.log(`Error fetching file ${fileId}:`, fileErr.message);
        }
      }
    } catch (assocErr) {
      console.log('Error fetching ticket file associations:', assocErr.message);
    }

    // Method 2: Get attachments from engagements (notes, emails, etc.)
    const response = await client.apiRequest({
      method: 'GET',
      path: `/engagements/v1/engagements/associated/TICKET/${ticketId}/paged`,
      qs: { limit: 100 },
    });

    const data = await response.json();
    const engagements = data.results || [];
    console.log(`Found ${engagements.length} engagements`);

    for (const engagement of engagements) {
      const attachmentIds = engagement.attachments || [];
      for (const attachment of attachmentIds) {
        const fileId = attachment.id;
        if (seenFileIds.has(fileId)) continue;
        seenFileIds.add(fileId);

        try {
          console.log(`Fetching file info for ${fileId}...`);
          const fileResponse = await client.apiRequest({
            method: 'GET',
            path: `/files/v3/files/${fileId}`,
          });
          const fileInfo = await fileResponse.json();
          console.log(`File info for ${fileId}:`, JSON.stringify(fileInfo).substring(0, 300));

          const signedUrlResponse = await client.apiRequest({
            method: 'GET',
            path: `/files/v3/files/${fileId}/signed-url`,
          });
          const signedUrlData = await signedUrlResponse.json();
          console.log(`Signed URL for ${fileId}:`, JSON.stringify(signedUrlData).substring(0, 200));

          attachments.push({
            id: fileId,
            name: fileInfo.name,
            size: fileInfo.size,
            type: fileInfo.type || fileInfo.extension,
            extension: fileInfo.extension,
            url: signedUrlData.url,
            expiresAt: signedUrlData.expiresAt,
            source: 'engagement',
            engagementId: engagement.engagement?.id,
            engagementType: engagement.engagement?.type,
          });
        } catch (fileErr) {
          console.log(`Error fetching file ${fileId}:`, fileErr.message, fileErr.stack);
          // Still add the attachment with minimal info so user knows it exists
          attachments.push({
            id: fileId,
            name: `File ${fileId}`,
            size: null,
            source: 'engagement',
            engagementId: engagement.engagement?.id,
            engagementType: engagement.engagement?.type,
            error: fileErr.message,
          });
        }
      }
    }
  } catch (err) {
    console.error('Error fetching ticket attachments:', err.message);
  }

  console.log(`Returning ${attachments.length} total attachments`);
  return attachments;
}

/**
 * Get a signed URL for a specific file
 * @param {string} fileId
 * @returns {Promise<Object>}
 */
async function getFileSignedUrl(fileId) {
  const client = await getHubSpotClient();

  const signedUrlResponse = await client.apiRequest({
    method: 'GET',
    path: `/files/v3/files/${fileId}/signed-url`,
  });

  return signedUrlResponse;
}

/**
 * Get contact by email
 * @param {string} email
 * @returns {Promise<Object|null>}
 */
async function getContactByEmail(email) {
  const client = await getHubSpotClient();

  try {
    const response = await client.crm.contacts.searchApi.doSearch({
      filterGroups: [
        {
          filters: [
            {
              propertyName: 'email',
              operator: 'EQ',
              value: email,
            },
          ],
        },
      ],
      properties: ['firstname', 'lastname', 'email'],
      limit: 1,
    });

    return response.results?.[0] || null;
  } catch (err) {
    return null;
  }
}

/**
 * Get ticket conversation content (original post + all communications)
 * Includes: emails, notes, calls, meetings, tasks, LinkedIn messages, WhatsApp, etc.
 * @param {string} ticketId
 * @returns {Promise<Object>} - { originalPost, latestMessage, allMessages }
 */
async function getTicketConversation(ticketId) {
  const client = await getHubSpotClient();

  // Get ticket details (original post is in the 'content' property)
  const ticket = await client.crm.tickets.basicApi.getById(ticketId, [
    'subject',
    'content',
    'createdate',
    'hs_lastmodifieddate',
  ]);

  const originalPost = {
    subject: ticket.properties.subject || '',
    content: ticket.properties.content || '',
    createdAt: ticket.properties.createdate,
  };

  // Get all engagements associated with the ticket (emails, notes, calls, meetings, tasks, etc.)
  let allMessages = [];

  try {
    const response = await client.apiRequest({
      method: 'GET',
      path: `/engagements/v1/engagements/associated/TICKET/${ticketId}/paged`,
      qs: { limit: 100 },
    });

    const data = await response.json();
    const engagements = data.results || [];

    for (const engagementData of engagements) {
      const engagement = engagementData.engagement || {};
      const metadata = engagementData.metadata || {};
      const type = engagement.type;
      const timestamp = engagement.timestamp;

      let body = '';
      let subject = '';
      let from = '';
      let messageType = type;

      switch (type) {
        case 'EMAIL':
          subject = metadata.subject || '';
          body = metadata.text || metadata.html || '';
          from = metadata.from?.email || metadata.from?.firstName || '';
          // Clean HTML if present
          if (metadata.html && !metadata.text) {
            body = metadata.html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          }
          break;

        case 'NOTE':
          body = metadata.body || '';
          break;

        case 'CALL':
          body = metadata.body || '';
          if (metadata.durationMilliseconds) {
            const mins = Math.round(metadata.durationMilliseconds / 60000);
            body = `[Call - ${mins} min] ${body}`;
          }
          break;

        case 'MEETING':
          subject = metadata.title || 'Meeting';
          body = metadata.body || '';
          body = `[Meeting: ${subject}] ${body}`;
          break;

        case 'TASK':
          subject = metadata.subject || 'Task';
          body = metadata.body || '';
          body = `[Task: ${subject}] ${body}`;
          break;

        case 'INCOMING_EMAIL':
        case 'FORWARDED_EMAIL':
          subject = metadata.subject || '';
          body = metadata.text || metadata.html || '';
          from = metadata.from?.email || '';
          if (metadata.html && !metadata.text) {
            body = metadata.html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
          }
          messageType = 'EMAIL';
          break;

        default:
          // Handle other engagement types (LinkedIn, WhatsApp, SMS, etc.)
          body = metadata.body || metadata.text || metadata.message || '';
          if (metadata.subject) {
            subject = metadata.subject;
          }
      }

      // Skip empty messages and Git-Spot generated notes (check both old and new formats)
      if (!body || body.startsWith('<strong>Git-Spot internal only note') || body.startsWith('**Git-Spot internal only note') || body.startsWith('## Git-Spot') || body.startsWith('**[GitSpot]**') || body.startsWith('**[Git-Spot]**')) {
        continue;
      }

      allMessages.push({
        id: engagement.id,
        type: messageType,
        subject,
        body,
        from,
        timestamp,
        createdBy: engagement.createdBy,
      });
    }

    // Sort by timestamp ascending (oldest first)
    allMessages.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  } catch (err) {
    console.error('Error fetching ticket engagements:', err.message);
  }

  // Get latest message (last in sorted array)
  const latestMessage = allMessages.length > 0 ? allMessages[allMessages.length - 1] : null;

  return {
    originalPost,
    latestMessage,
    allMessages,
  };
}

// ============================================
// Custom Events for GitHub Activity Tracking
// ============================================

/**
 * Custom Event Suffixes for GitHub activities
 * Each event type corresponds to a GitHub webhook event we handle
 *
 * HubSpot Custom Events naming:
 * - Full event name format: pe{PORTAL_ID}_{suffix}
 * - Portal ID is fetched dynamically from the HubSpot API
 * - Example: pe47154016_gitspot_issue_linked
 *
 * Setup process (sandbox or production):
 * 1. Configure HubSpot private app token with scopes:
 *    - behavioral_events.event_definitions.read_write
 *    - behavioral_events.send
 *    - account-info.security.read
 * 2. Deploy the application
 * 3. Call POST /api/auth/events/initialize to create event definitions
 * 4. Events will automatically use the correct portal ID
 */
const CUSTOM_EVENT_SUFFIXES = {
  // Issue lifecycle events
  ISSUE_CREATED: 'gitspot_issue_created',
  ISSUE_LINKED: 'gitspot_issue_linked',
  ISSUE_OPENED: 'gitspot_issue_opened',
  ISSUE_CLOSED: 'gitspot_issue_closed',
  ISSUE_REOPENED: 'gitspot_issue_reopened',
  ISSUE_COMMENT: 'gitspot_issue_comment',
  ISSUE_ASSIGNED: 'gitspot_issue_assigned',
  ISSUE_LABELED: 'gitspot_issue_labeled',
  // PR and commit events
  PULL_REQUEST_OPENED: 'gitspot_pr_opened',
  PULL_REQUEST_CLOSED: 'gitspot_pr_closed',
  PULL_REQUEST_MERGED: 'gitspot_pr_merged',
  COMMIT: 'gitspot_commit',
};

// Cache for portal ID
let cachedPortalId = null;

/**
 * Get the HubSpot portal ID from the API
 * @returns {Promise<string>}
 */
async function getPortalId() {
  if (cachedPortalId) return cachedPortalId;

  const client = await getHubSpotClient();
  try {
    const response = await client.apiRequest({
      method: 'GET',
      path: '/account-info/v3/details',
    });
    const data = await response.json();
    cachedPortalId = String(data.portalId);
    console.log(`Cached portal ID: ${cachedPortalId}`);
    return cachedPortalId;
  } catch (err) {
    console.error('Error fetching portal ID:', err.message);
    throw new Error('Failed to fetch portal ID - ensure HubSpot token has account-info.security.read scope');
  }
}

/**
 * Get the full event name with portal prefix
 * @param {string} eventSuffix - The event suffix (e.g., 'gitspot_issue_linked')
 * @returns {Promise<string>}
 */
async function getFullEventName(eventSuffix) {
  const portalId = await getPortalId();
  return `pe${portalId}_${eventSuffix}`;
}

// Legacy export for backwards compatibility (suffixes only, portal ID added dynamically)
const CUSTOM_EVENT_TYPES = CUSTOM_EVENT_SUFFIXES;

/**
 * Create a custom event definition (one-time setup)
 * Note: Custom events must be created in HubSpot UI or via this API
 * @param {string} eventName - Internal event name (e.g., 'pe_gitspot_issue_linked')
 * @param {string} label - Display label (e.g., 'GitHub Issue Linked')
 * @param {Array} properties - Array of property definitions
 * @returns {Promise<Object>}
 */
async function createCustomEventDefinition(eventName, label, properties = []) {
  // Build the event definition per HubSpot API spec
  // Note: propertyDefinitions and includeDefaultProperties are required
  const eventDefinition = {
    name: eventName,
    label: label,
    primaryObject: 'TICKET',
    includeDefaultProperties: true,
    propertyDefinitions: properties || [],
  };

  console.log(`Creating event definition: ${JSON.stringify(eventDefinition)}`);

  try {
    // Use fetch directly instead of client.apiRequest to ensure proper JSON handling
    const secrets = await require('./secrets').getSecrets();
    const accessToken = secrets['hubspot-github-hubspot-token'];

    const response = await fetch('https://api.hubapi.com/events/v3/event-definitions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(eventDefinition),
    });

    // Check if response is ok
    if (!response.ok) {
      const errorBody = await response.text();
      console.error(`Event definition creation failed: ${response.status} - ${errorBody}`);
      return {
        status: 'error',
        httpStatus: response.status,
        message: errorBody,
      };
    }

    const data = await response.json();
    console.log(`Event definition created: ${JSON.stringify(data)}`);
    return data;
  } catch (err) {
    console.error(`Event definition error: ${err.message}`, err);
    // Event may already exist
    if (err.message?.includes('already exists') || err.code === 409) {
      console.log(`Event definition ${eventName} already exists`);
      return { name: eventName, exists: true };
    }
    return {
      status: 'error',
      message: err.message,
      correlationId: err.correlationId,
      category: err.category || 'UNKNOWN',
    };
  }
}

/**
 * Get all custom event definitions
 * @returns {Promise<Array>}
 */
async function getCustomEventDefinitions() {
  const client = await getHubSpotClient();

  try {
    const response = await client.apiRequest({
      method: 'GET',
      path: '/events/v3/event-definitions',
    });
    const data = await response.json();
    return data.results || [];
  } catch (err) {
    console.error('Error fetching event definitions:', err.message);
    return [];
  }
}

/**
 * Send a custom event to HubSpot
 * @param {string} eventName - The event type name
 * @param {string} ticketId - The ticket object ID
 * @param {Object} properties - Event properties
 * @returns {Promise<Object>}
 */
async function sendCustomEvent(eventName, ticketId, properties = {}) {
  const client = await getHubSpotClient();

  // HubSpot Custom Behavioral Events API requires specific structure
  // See: https://developers.hubspot.com/docs/api/events/send
  const eventData = {
    eventName: eventName,
    objectId: String(ticketId),
    occurredAt: new Date().toISOString(),
    properties: properties,
  };

  try {
    console.log(`Sending custom event: ${JSON.stringify(eventData)}`);
    const response = await client.apiRequest({
      method: 'POST',
      path: '/events/v3/send',
      body: eventData,
    });

    // Try to get response body for debugging
    let responseBody = null;
    try {
      responseBody = await response.json();
    } catch (e) {
      // Response might be empty on success
    }

    console.log(`Custom event ${eventName} sent for ticket ${ticketId}, status: ${response.status}, body: ${JSON.stringify(responseBody)}`);

    if (response.status >= 400) {
      console.error(`Event send failed with status ${response.status}:`, responseBody);
      return { success: false, status: response.status, error: responseBody };
    }

    return { success: true, eventName, ticketId };
  } catch (err) {
    console.error(`Error sending custom event ${eventName}:`, err.message);
    if (err.body) {
      console.error('Error body:', JSON.stringify(err.body));
    }
    if (err.response) {
      try {
        const errBody = await err.response.json();
        console.error('Response error body:', JSON.stringify(errBody));
      } catch (e) {
        // ignore
      }
    }
    // Don't throw - events are supplementary, shouldn't break main flow
    return { success: false, error: err.message };
  }
}

/**
 * Send GitHub Issue Linked event
 * @param {string} ticketId
 * @param {Object} issueData - { issueNumber, issueTitle, issueUrl, repository, createdBy }
 */
async function sendIssueLinkEvent(ticketId, issueData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_LINKED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(issueData.issueNumber),
    issue_title: issueData.issueTitle || '',
    issue_url: issueData.issueUrl || '',
    repository: issueData.repository || '',
    linked_by: issueData.createdBy || '',
  });
}

/**
 * Send GitHub Issue Created event
 * @param {string} ticketId
 * @param {Object} eventData - { issueNumber, issueTitle, issueUrl, repository, createdBy }
 */
async function sendIssueCreatedEvent(ticketId, eventData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_CREATED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(eventData.issueNumber),
    issue_title: eventData.issueTitle || '',
    issue_url: eventData.issueUrl || '',
    repository: eventData.repository || '',
    created_by: eventData.createdBy || '',
  });
}

/**
 * Send GitHub Issue Opened event
 * @param {string} ticketId
 * @param {Object} eventData - { issueNumber, issueTitle, issueUrl, repository }
 */
async function sendIssueOpenedEvent(ticketId, eventData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_OPENED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(eventData.issueNumber),
    issue_title: eventData.issueTitle || '',
    issue_url: eventData.issueUrl || '',
    repository: eventData.repository || '',
  });
}

/**
 * Send GitHub Issue Closed event
 * @param {string} ticketId
 * @param {Object} eventData - { issueNumber, issueTitle, issueUrl, repository, closedBy }
 */
async function sendIssueClosedEvent(ticketId, eventData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_CLOSED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(eventData.issueNumber),
    issue_title: eventData.issueTitle || '',
    issue_url: eventData.issueUrl || '',
    repository: eventData.repository || '',
    closed_by: eventData.closedBy || '',
  });
}

/**
 * Send GitHub Issue Reopened event
 * @param {string} ticketId
 * @param {Object} eventData - { issueNumber, issueTitle, issueUrl, repository, reopenedBy }
 */
async function sendIssueReopenedEvent(ticketId, eventData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_REOPENED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(eventData.issueNumber),
    issue_title: eventData.issueTitle || '',
    issue_url: eventData.issueUrl || '',
    repository: eventData.repository || '',
    reopened_by: eventData.reopenedBy || '',
  });
}

/**
 * Send GitHub Issue State Changed event - routes to specific event based on action
 * @param {string} ticketId
 * @param {Object} eventData - { action, issueNumber, issueTitle, issueUrl, repository, actor }
 */
async function sendIssueStateEvent(ticketId, eventData) {
  const action = eventData.action || '';
  const actor = eventData.actor || eventData.closedBy || eventData.reopenedBy || '';

  switch (action) {
    case 'opened':
      return sendIssueOpenedEvent(ticketId, eventData);
    case 'closed':
      return sendIssueClosedEvent(ticketId, { ...eventData, closedBy: actor });
    case 'reopened':
      return sendIssueReopenedEvent(ticketId, { ...eventData, reopenedBy: actor });
    default:
      // For unknown actions, use opened as fallback
      console.log(`Unknown issue action: ${action}, using opened event`);
      return sendIssueOpenedEvent(ticketId, eventData);
  }
}

/**
 * Send GitHub Issue Comment event
 * @param {string} ticketId
 * @param {Object} commentData - { issueNumber, issueUrl, repository, author, commentBody }
 */
async function sendIssueCommentEvent(ticketId, commentData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_COMMENT);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(commentData.issueNumber),
    issue_url: commentData.issueUrl || '',
    repository: commentData.repository || '',
    author: commentData.author || '',
    comment_preview: (commentData.commentBody || '').substring(0, 200),
  });
}

/**
 * Send GitHub PR Opened event
 * @param {string} ticketId
 * @param {Object} prData - { prNumber, prTitle, prUrl, repository, author }
 */
async function sendPrOpenedEvent(ticketId, prData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.PULL_REQUEST_OPENED);
  return sendCustomEvent(eventName, ticketId, {
    pr_number: String(prData.prNumber),
    pr_title: prData.prTitle || '',
    pr_url: prData.prUrl || '',
    repository: prData.repository || '',
    author: prData.author || '',
  });
}

/**
 * Send GitHub PR Closed event
 * @param {string} ticketId
 * @param {Object} prData - { prNumber, prTitle, prUrl, repository, author }
 */
async function sendPrClosedEvent(ticketId, prData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.PULL_REQUEST_CLOSED);
  return sendCustomEvent(eventName, ticketId, {
    pr_number: String(prData.prNumber),
    pr_title: prData.prTitle || '',
    pr_url: prData.prUrl || '',
    repository: prData.repository || '',
    author: prData.author || '',
  });
}

/**
 * Send GitHub PR Merged event
 * @param {string} ticketId
 * @param {Object} prData - { prNumber, prTitle, prUrl, repository, author, mergedBy }
 */
async function sendPrMergedEvent(ticketId, prData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.PULL_REQUEST_MERGED);
  return sendCustomEvent(eventName, ticketId, {
    pr_number: String(prData.prNumber),
    pr_title: prData.prTitle || '',
    pr_url: prData.prUrl || '',
    repository: prData.repository || '',
    author: prData.author || '',
    merged_by: prData.mergedBy || '',
  });
}

/**
 * Send GitHub Pull Request event - routes to specific event based on action
 * @param {string} ticketId
 * @param {Object} prData - { action, prNumber, prTitle, prUrl, repository, author, merged, mergedBy }
 */
async function sendPullRequestEvent(ticketId, prData) {
  const action = prData.action || '';

  // Check if merged
  if (prData.merged || action === 'merged') {
    return sendPrMergedEvent(ticketId, prData);
  }

  switch (action) {
    case 'opened':
      return sendPrOpenedEvent(ticketId, prData);
    case 'closed':
      return sendPrClosedEvent(ticketId, prData);
    default:
      // For other actions (edited, etc.), use opened as fallback
      console.log(`Unknown PR action: ${action}, using opened event`);
      return sendPrOpenedEvent(ticketId, prData);
  }
}

/**
 * Send GitHub Commit event
 * @param {string} ticketId
 * @param {Object} commitData - { commitSha, commitMessage, commitUrl, repository, author }
 */
async function sendCommitEvent(ticketId, commitData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.COMMIT);
  return sendCustomEvent(eventName, ticketId, {
    commit_sha: (commitData.commitSha || '').substring(0, 7),
    commit_message: (commitData.commitMessage || '').substring(0, 200),
    commit_url: commitData.commitUrl || '',
    repository: commitData.repository || '',
    author: commitData.author || '',
  });
}

/**
 * Send GitHub Issue Assigned event
 * @param {string} ticketId
 * @param {Object} assignData - { issueNumber, issueUrl, repository, assignee }
 */
async function sendIssueAssignedEvent(ticketId, assignData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_ASSIGNED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(assignData.issueNumber),
    issue_url: assignData.issueUrl || '',
    repository: assignData.repository || '',
    assignee: assignData.assignee || '',
  });
}

/**
 * Send GitHub Issue Labeled event
 * @param {string} ticketId
 * @param {Object} labelData - { issueNumber, issueUrl, repository, labels }
 */
async function sendIssueLabeledEvent(ticketId, labelData) {
  const eventName = await getFullEventName(CUSTOM_EVENT_SUFFIXES.ISSUE_LABELED);
  return sendCustomEvent(eventName, ticketId, {
    issue_number: String(labelData.issueNumber),
    issue_url: labelData.issueUrl || '',
    repository: labelData.repository || '',
    labels: labelData.labels || '',
  });
}

/**
 * Initialize all Git-Spot custom event definitions
 * Call this once during setup to create the event schemas in HubSpot
 * @returns {Promise<Object>} - Results of event definition creation
 */
async function initializeCustomEvents() {
  const results = {};

  // When CREATING event definitions, use just the suffix - HubSpot auto-adds the pe{portalId}_ prefix
  // When SENDING events, use the full name with prefix (via getFullEventName)

  // Standard issue properties used across multiple events
  const issueProperties = [
    { name: 'issue_number', label: 'Issue Number', type: 'string' },
    { name: 'issue_title', label: 'Issue Title', type: 'string' },
    { name: 'issue_url', label: 'Issue URL', type: 'string' },
    { name: 'repository', label: 'Repository', type: 'string' },
  ];

  // Issue Created event
  results.issueCreated = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_CREATED,
    'Git-Spot: Issue Created',
    [...issueProperties, { name: 'created_by', label: 'Created By', type: 'string' }]
  );

  // Issue Linked event
  results.issueLinked = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_LINKED,
    'Git-Spot: Issue Linked',
    [...issueProperties, { name: 'linked_by', label: 'Linked By', type: 'string' }]
  );

  // Issue Opened event
  results.issueOpened = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_OPENED,
    'Git-Spot: Issue Opened',
    issueProperties
  );

  // Issue Closed event
  results.issueClosed = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_CLOSED,
    'Git-Spot: Issue Closed',
    [...issueProperties, { name: 'closed_by', label: 'Closed By', type: 'string' }]
  );

  // Issue Reopened event
  results.issueReopened = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_REOPENED,
    'Git-Spot: Issue Reopened',
    [...issueProperties, { name: 'reopened_by', label: 'Reopened By', type: 'string' }]
  );

  // Issue Comment event
  results.issueComment = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_COMMENT,
    'Git-Spot: Issue Comment',
    [
      { name: 'issue_number', label: 'Issue Number', type: 'string' },
      { name: 'issue_url', label: 'Issue URL', type: 'string' },
      { name: 'repository', label: 'Repository', type: 'string' },
      { name: 'author', label: 'Author', type: 'string' },
      { name: 'comment_preview', label: 'Comment Preview', type: 'string' },
    ]
  );

  // Issue Assigned event
  results.issueAssigned = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_ASSIGNED,
    'Git-Spot: Issue Assigned',
    [
      { name: 'issue_number', label: 'Issue Number', type: 'string' },
      { name: 'issue_url', label: 'Issue URL', type: 'string' },
      { name: 'repository', label: 'Repository', type: 'string' },
      { name: 'assignee', label: 'Assignee', type: 'string' },
    ]
  );

  // Issue Labeled event
  results.issueLabeled = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.ISSUE_LABELED,
    'Git-Spot: Issue Labeled',
    [
      { name: 'issue_number', label: 'Issue Number', type: 'string' },
      { name: 'issue_url', label: 'Issue URL', type: 'string' },
      { name: 'repository', label: 'Repository', type: 'string' },
      { name: 'labels', label: 'Labels', type: 'string' },
    ]
  );

  // Standard PR properties
  const prProperties = [
    { name: 'pr_number', label: 'PR Number', type: 'string' },
    { name: 'pr_title', label: 'PR Title', type: 'string' },
    { name: 'pr_url', label: 'PR URL', type: 'string' },
    { name: 'repository', label: 'Repository', type: 'string' },
    { name: 'author', label: 'Author', type: 'string' },
  ];

  // Pull Request Opened event
  results.prOpened = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.PULL_REQUEST_OPENED,
    'Git-Spot: PR Opened',
    prProperties
  );

  // Pull Request Closed event
  results.prClosed = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.PULL_REQUEST_CLOSED,
    'Git-Spot: PR Closed',
    prProperties
  );

  // Pull Request Merged event
  results.prMerged = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.PULL_REQUEST_MERGED,
    'Git-Spot: PR Merged',
    [...prProperties, { name: 'merged_by', label: 'Merged By', type: 'string' }]
  );

  // Commit event
  results.commit = await createCustomEventDefinition(
    CUSTOM_EVENT_SUFFIXES.COMMIT,
    'Git-Spot: Commit',
    [
      { name: 'commit_sha', label: 'Commit SHA', type: 'string' },
      { name: 'commit_message', label: 'Commit Message', type: 'string' },
      { name: 'commit_url', label: 'Commit URL', type: 'string' },
      { name: 'repository', label: 'Repository', type: 'string' },
      { name: 'author', label: 'Author', type: 'string' },
    ]
  );

  return results;
}

module.exports = {
  getHubSpotClient,
  getTicket,
  getTicketAssociations,
  createTicketNote,
  getTicketNotes,
  searchTickets,
  updateTicket,
  createTimelineEvent,
  getContactByEmail,
  getTicketAttachments,
  getFileSignedUrl,
  getTicketConversation,
  formatGitSpotNote,
  // Custom Events
  CUSTOM_EVENT_TYPES,
  CUSTOM_EVENT_SUFFIXES,
  createCustomEventDefinition,
  getCustomEventDefinitions,
  sendCustomEvent,
  // Issue events
  sendIssueLinkEvent,
  sendIssueCreatedEvent,
  sendIssueOpenedEvent,
  sendIssueClosedEvent,
  sendIssueReopenedEvent,
  sendIssueStateEvent, // Routes to specific event based on action
  sendIssueCommentEvent,
  sendIssueAssignedEvent,
  sendIssueLabeledEvent,
  // PR events
  sendPrOpenedEvent,
  sendPrClosedEvent,
  sendPrMergedEvent,
  sendPullRequestEvent, // Routes to specific event based on action
  // Other events
  sendCommitEvent,
  initializeCustomEvents,
};
