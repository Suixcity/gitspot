const express = require('express');
const router = express.Router();

const firestore = require('../services/firestore');
const hubspot = require('../services/hubspot');
const { verifyGitHubWebhook } = require('../middleware/security');

const LABEL_DEBOUNCE_MS = 5000; // 5 second debounce window

/**
 * Check if we should skip a label event due to debouncing
 * Uses Firestore transaction for atomic check-and-set
 * @param {number} issueId
 * @returns {Promise<boolean>} true if we should skip this event
 */
async function shouldSkipLabelEvent(issueId) {
  const db = firestore.getFirestore();
  const docRef = db.collection('label_debounce').doc(String(issueId));
  const now = Date.now();

  try {
    const shouldSkip = await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(docRef);

      if (doc.exists) {
        const lastTimestamp = doc.data().timestamp;
        const timeSinceLastEvent = now - lastTimestamp;

        if (timeSinceLastEvent < LABEL_DEBOUNCE_MS) {
          // Within debounce window - skip this event
          console.log(`Label debounce: Skipping for issue ${issueId} (${timeSinceLastEvent}ms since last)`);
          return true;
        }
      }

      // Either no previous event or outside debounce window - claim this slot
      transaction.set(docRef, {
        timestamp: now,
        issueId,
      });
      console.log(`Label debounce: Processing event for issue ${issueId}`);
      return false;
    });

    return shouldSkip;
  } catch (err) {
    // Transaction contention - if we get here, another transaction won
    // Check if the error is due to contention (common with simultaneous writes)
    if (err.code === 10 || err.message?.includes('ABORTED')) {
      console.log(`Label debounce: Transaction aborted for issue ${issueId}, skipping`);
      return true; // Skip - another instance is handling it
    }
    console.error('Error in label debounce:', err);
    return false; // On unexpected error, don't skip
  }
}

/**
 * Get notification mode from settings
 * @param {string} portalId
 * @returns {Promise<{createNotes: boolean, createEvents: boolean}>}
 */
async function getNotificationFlags(portalId = 'default') {
  const settings = await firestore.getSettings(portalId);
  const mode = settings.notificationMode || 'both';

  return {
    createNotes: mode === 'both' || mode === 'notes',
    createEvents: mode === 'both' || mode === 'events',
  };
}

/**
 * POST /api/webhooks/github
 * Handle GitHub webhooks for real-time updates
 */
router.post('/github', verifyGitHubWebhook, async (req, res, next) => {
  try {
    const event = req.headers['x-github-event'];
    const payload = req.body;

    console.log(`Received GitHub webhook: ${event}`);

    switch (event) {
      case 'issues':
        await handleIssueEvent(payload);
        break;
      case 'issue_comment':
        await handleIssueCommentEvent(payload);
        break;
      case 'pull_request':
        await handlePullRequestEvent(payload);
        break;
      case 'push':
        await handlePushEvent(payload);
        break;
      case 'installation':
        await handleInstallationEvent(payload);
        break;
      default:
        console.log(`Unhandled event type: ${event}`);
    }

    res.json({ received: true });
  } catch (err) {
    console.error('Webhook error:', err);
    next(err);
  }
});

/**
 * Handle issue events (opened, closed, reopened, etc.)
 * This is the single source of truth for all HubSpot notes/events related to issue changes.
 * Both HubSpot UI actions and direct GitHub actions trigger webhooks that come here.
 */
async function handleIssueEvent(payload) {
  const { action, issue, repository } = payload;

  // Find linked ticket
  const ticketLink = await firestore.getTicketByIssue(issue.id);
  if (!ticketLink) {
    console.log(`No ticket linked to issue #${issue.number}`);
    return;
  }

  const repoFullName = `${repository.owner.login}/${repository.name}`;

  // Update the link with new issue state
  await firestore.updateIssueLink(ticketLink.ticketId, issue.id, {
    state: issue.state,
    title: issue.title,
  });

  // Get notification preferences using portal ID from the ticket link
  const { createNotes, createEvents } = await getNotificationFlags(ticketLink.portalId);

  // Create a note on the ticket (if enabled)
  if (createNotes) {
    const actionMap = {
      opened: 'Issue Opened',
      closed: 'Issue Closed',
      reopened: 'Issue Reopened',
      edited: 'Issue Edited',
      assigned: 'Issue Assigned',
      unassigned: 'Issue Unassigned',
      labeled: 'Labels Updated',
      unlabeled: 'Labels Updated',
    };

    const actionText = actionMap[action] || `Issue ${action}`;
    const details = action === 'assigned' && issue.assignee ? `Assigned to: @${issue.assignee.login}` : null;

    await hubspot.createTicketNote(
      ticketLink.ticketId,
      hubspot.formatGitSpotNote(actionText, {
        issueNumber: issue.number,
        issueTitle: issue.title,
        issueUrl: issue.html_url,
        repository: repoFullName,
        details,
      })
    );
  }

  // Send custom event based on action type (if enabled)
  if (createEvents) {
    if (['opened', 'closed', 'reopened'].includes(action)) {
      await hubspot.sendIssueStateEvent(ticketLink.ticketId, {
        action,
        issueNumber: issue.number,
        issueTitle: issue.title,
        issueUrl: issue.html_url,
        repository: repoFullName,
      });
    } else if (['assigned', 'unassigned'].includes(action)) {
      await hubspot.sendIssueAssignedEvent(ticketLink.ticketId, {
        issueNumber: issue.number,
        issueUrl: issue.html_url,
        repository: repoFullName,
        assignee: issue.assignee?.login || '',
        action,
      });
    } else if (['labeled', 'unlabeled'].includes(action)) {
      // Debounce label events - GitHub sends one webhook per label when multiple are added
      if (await shouldSkipLabelEvent(issue.id)) {
        console.log(`Skipping duplicate label event for issue #${issue.number}`);
      } else {
        const labelNames = (issue.labels || []).map((l) => l.name).join(', ');
        await hubspot.sendIssueLabeledEvent(ticketLink.ticketId, {
          issueNumber: issue.number,
          issueUrl: issue.html_url,
          repository: repoFullName,
          labels: labelNames,
          action,
        });
      }
    }
  }
}

/**
 * Handle issue comment events
 */
async function handleIssueCommentEvent(payload) {
  const { action, issue, comment, repository } = payload;

  if (action !== 'created') return;

  // Check if this is a comment we created (to prevent loops)
  if (comment.body.includes('**Comment from HubSpot Ticket')) {
    console.log('Skipping comment originated from HubSpot');
    return;
  }

  // Check if already synced
  const alreadySynced = await firestore.getSyncedCommentByGitHub(comment.id);
  if (alreadySynced) {
    console.log('Comment already synced');
    return;
  }

  // Find linked ticket
  const ticketLink = await firestore.getTicketByIssue(issue.id);
  if (!ticketLink) {
    console.log(`No ticket linked to issue #${issue.number}`);
    return;
  }

  // Get settings to check if comment sync is enabled and notification preferences
  const settings = await firestore.getSettings(ticketLink.portalId || 'default');
  if (!settings.commentSyncEnabled) {
    console.log('Comment sync disabled');
    return;
  }

  const { createNotes, createEvents } = await getNotificationFlags(ticketLink.portalId);
  const repoFullName = `${repository.owner.login}/${repository.name}`;

  // Create a note on the ticket with the GitHub comment (if enabled)
  let note = null;
  if (createNotes) {
    note = await hubspot.createTicketNote(
      ticketLink.ticketId,
      hubspot.formatGitSpotNote('New Comment from GitHub', {
        issueNumber: issue.number,
        issueUrl: issue.html_url,
        repository: repoFullName,
        author: comment.user.login,
        details: comment.body,
      })
    );
  }

  // Send custom event for the comment (if enabled)
  if (createEvents) {
    await hubspot.sendIssueCommentEvent(ticketLink.ticketId, {
      issueNumber: issue.number,
      issueUrl: issue.html_url,
      repository: repoFullName,
      author: comment.user.login,
      commentBody: comment.body,
    });
  }

  // Track the sync (use note.id if available, otherwise use placeholder)
  await firestore.trackCommentSync(note?.id || 'no-note', comment.id, 'github_to_hubspot');
}

/**
 * Handle pull request events
 */
async function handlePullRequestEvent(payload) {
  const { action, pull_request, repository } = payload;

  // Only handle merged and closed events
  if (!['closed', 'opened'].includes(action)) return;

  // Check if PR body references any issues
  const issueRefs = extractIssueReferences(pull_request.body || '');
  const repoFullName = `${repository.owner.login}/${repository.name}`;

  for (const issueNumber of issueRefs) {
    // Find linked ticket for this issue
    const ticketLink = await firestore.getTicketByIssue(issueNumber);
    if (!ticketLink) continue;

    // Get notification preferences using portal ID from the ticket link
    const { createNotes, createEvents } = await getNotificationFlags(ticketLink.portalId);

    // Create note (if enabled)
    if (createNotes) {
      let actionText;
      let details = null;
      if (action === 'opened') {
        actionText = 'Pull Request Opened';
        details = 'References linked issue';
      } else if (pull_request.merged) {
        actionText = 'Pull Request Merged';
      } else {
        actionText = 'Pull Request Closed';
        details = 'Closed without merging';
      }

      await hubspot.createTicketNote(
        ticketLink.ticketId,
        hubspot.formatGitSpotNote(actionText, {
          issueNumber: pull_request.number,
          issueTitle: pull_request.title,
          issueUrl: pull_request.html_url,
          repository: repoFullName,
          author: pull_request.user?.login,
          details,
        })
      );
    }

    // Send custom event for the pull request (if enabled)
    if (createEvents) {
      await hubspot.sendPullRequestEvent(ticketLink.ticketId, {
        action: pull_request.merged ? 'merged' : action,
        prNumber: pull_request.number,
        prTitle: pull_request.title,
        prUrl: pull_request.html_url,
        repository: repoFullName,
        author: pull_request.user?.login,
        merged: pull_request.merged,
      });
    }
  }
}

/**
 * Handle push events (commits)
 */
async function handlePushEvent(payload) {
  const { commits, repository } = payload;
  const repoFullName = `${repository.owner.login}/${repository.name}`;

  // Get notification preferences
  const { createNotes, createEvents } = await getNotificationFlags();

  for (const commit of commits) {
    // Check for ticket references in commit message
    const ticketRefs = extractTicketReferences(commit.message);

    for (const ticketId of ticketRefs) {
      try {
        // Verify ticket exists
        await hubspot.getTicket(ticketId);

        const shortSha = commit.id.substring(0, 7);
        const commitMessage = commit.message.split('\n')[0];

        // Create a note about the commit (if enabled)
        if (createNotes) {
          await hubspot.createTicketNote(
            ticketId,
            hubspot.formatGitSpotNote('New Commit', {
              repository: repoFullName,
              author: commit.author.name,
              details: `[\`${shortSha}\`](${commit.url}) ${commitMessage}`,
            })
          );
        }

        // Send custom event for the commit (if enabled)
        if (createEvents) {
          await hubspot.sendCommitEvent(ticketId, {
            commitSha: commit.id,
            commitMessage: commitMessage,
            commitUrl: commit.url,
            repository: repoFullName,
            author: commit.author.name,
          });
        }
      } catch (err) {
        console.log(`Ticket ${ticketId} not found or error creating note:`, err.message);
      }
    }
  }
}

/**
 * Handle GitHub App installation events
 */
async function handleInstallationEvent(payload) {
  const { action, installation } = payload;

  if (action === 'created') {
    await firestore.saveInstallation(installation);
    console.log(`GitHub App installed for ${installation.account.login}`);
  } else if (action === 'deleted') {
    // Handle uninstall if needed
    console.log(`GitHub App uninstalled from ${installation.account.login}`);
  }
}

/**
 * Extract issue numbers from text (e.g., #123, fixes #456)
 */
function extractIssueReferences(text) {
  const matches = text.match(/#(\d+)/g) || [];
  return matches.map((m) => parseInt(m.substring(1)));
}

/**
 * Extract ticket IDs from commit messages
 * Supports formats: TICKET-123, [TICKET-123], ticket-123
 */
function extractTicketReferences(text) {
  const pattern = /\[?TICKET[- ]?(\d+)\]?/gi;
  const matches = [];
  let match;

  while ((match = pattern.exec(text)) !== null) {
    matches.push(match[1]);
  }

  return matches;
}

/**
 * POST /api/webhooks/hubspot
 * Handle HubSpot webhooks
 */
router.post('/hubspot', async (req, res, next) => {
  try {
    const events = req.body;

    for (const event of events) {
      console.log(`Received HubSpot webhook: ${event.subscriptionType}`);

      if (event.subscriptionType === 'ticket.propertyChange') {
        await handleTicketPropertyChange(event);
      } else if (event.subscriptionType === 'ticket.creation') {
        await handleTicketCreation(event);
      }
    }

    res.json({ received: true });
  } catch (err) {
    console.error('HubSpot webhook error:', err);
    next(err);
  }
});

/**
 * Handle ticket property changes
 */
async function handleTicketPropertyChange(event) {
  const { objectId, propertyName, propertyValue } = event;

  // Could be used to sync certain ticket property changes to GitHub
  console.log(`Ticket ${objectId} property ${propertyName} changed to ${propertyValue}`);
}

/**
 * Handle new ticket creation
 */
async function handleTicketCreation(event) {
  const { objectId } = event;
  console.log(`New ticket created: ${objectId}`);
  // Could auto-create GitHub issues for new tickets based on rules
}

module.exports = router;
