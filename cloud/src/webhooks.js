/**
 * Standalone Cloud Function for handling webhooks
 * This allows webhooks to be deployed separately with different scaling
 */
const express = require('express');
const { Webhooks } = require('@octokit/webhooks');

const firestore = require('./services/firestore');
const hubspot = require('./services/hubspot');

const app = express();
app.use(express.json());

// Initialize GitHub webhook handler
const webhooks = new Webhooks({
  secret: process.env.GITHUB_WEBHOOK_SECRET,
});

// GitHub webhook endpoint
app.post('/github', async (req, res) => {
  try {
    const event = req.headers['x-github-event'];
    const signature = req.headers['x-hub-signature-256'];
    const payload = req.body;

    // Verify webhook signature
    try {
      await webhooks.verify(JSON.stringify(payload), signature);
    } catch (err) {
      console.error('Invalid webhook signature');
      return res.status(401).json({ error: 'Invalid signature' });
    }

    console.log(`Processing GitHub webhook: ${event}`);

    // Handle different event types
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
        console.log(`Unhandled event: ${event}`);
    }

    res.json({ received: true });
  } catch (err) {
    console.error('Webhook processing error:', err);
    res.status(500).json({ error: 'Processing failed' });
  }
});

// HubSpot webhook endpoint
app.post('/hubspot', async (req, res) => {
  try {
    const events = Array.isArray(req.body) ? req.body : [req.body];

    for (const event of events) {
      console.log(`Processing HubSpot webhook: ${event.subscriptionType}`);

      switch (event.subscriptionType) {
        case 'ticket.creation':
          await handleTicketCreation(event);
          break;
        case 'ticket.propertyChange':
          await handleTicketPropertyChange(event);
          break;
        case 'engagement.creation':
          await handleEngagementCreation(event);
          break;
        default:
          console.log(`Unhandled event: ${event.subscriptionType}`);
      }
    }

    res.json({ received: true });
  } catch (err) {
    console.error('HubSpot webhook error:', err);
    res.status(500).json({ error: 'Processing failed' });
  }
});

// GitHub Event Handlers
async function handleIssueEvent(payload) {
  const { action, issue, repository } = payload;

  const ticketLink = await firestore.getTicketByIssue(issue.id);
  if (!ticketLink) return;

  await firestore.updateIssueLink(ticketLink.ticketId, issue.id, {
    state: issue.state,
    title: issue.title,
  });

  const actionMap = {
    opened: 'Issue Opened',
    closed: issue.state_reason === 'completed' ? 'Issue Completed' : 'Issue Closed',
    reopened: 'Issue Reopened',
    edited: 'Issue Edited',
    assigned: 'Issue Assigned',
    unassigned: 'Issue Unassigned',
    labeled: 'Labels Updated',
    unlabeled: 'Labels Updated',
    milestoned: 'Milestone Updated',
    demilestoned: 'Milestone Removed',
  };

  const actionText = actionMap[action] || `Issue ${action}`;
  let details = null;
  if (action === 'assigned' && issue.assignee) {
    details = `Assigned to: @${issue.assignee.login}`;
  } else if (action === 'labeled' && payload.label) {
    details = `Label added: ${payload.label.name}`;
  } else if (action === 'unlabeled' && payload.label) {
    details = `Label removed: ${payload.label.name}`;
  } else if (action === 'milestoned' && issue.milestone) {
    details = `Milestone: ${issue.milestone.title}`;
  }

  await hubspot.createTicketNote(
    ticketLink.ticketId,
    hubspot.formatGitSpotNote(actionText, {
      issueNumber: issue.number,
      issueTitle: issue.title,
      issueUrl: issue.html_url,
      repository: `${payload.repository?.owner?.login || ''}/${payload.repository?.name || ''}`,
      details,
    })
  );
}

async function handleIssueCommentEvent(payload) {
  const { action, issue, comment } = payload;

  if (action !== 'created') return;

  // Prevent sync loops
  if (comment.body.includes('**Comment from HubSpot Ticket')) return;

  const alreadySynced = await firestore.getSyncedCommentByGitHub(comment.id);
  if (alreadySynced) return;

  const ticketLink = await firestore.getTicketByIssue(issue.id);
  if (!ticketLink) return;

  const settings = await firestore.getSettings('default');
  if (!settings.commentSyncEnabled) return;

  const message = hubspot.formatGitSpotNote('New Comment', {
    issueNumber: issue.number,
    issueTitle: issue.title,
    issueUrl: issue.html_url,
    author: comment.user.login,
    details: comment.body,
  });

  const note = await hubspot.createTicketNote(ticketLink.ticketId, message);
  await firestore.trackCommentSync(note.id, comment.id, 'github_to_hubspot');
}

async function handlePullRequestEvent(payload) {
  const { action, pull_request, repository } = payload;

  if (!['opened', 'closed', 'merged'].includes(action) && !pull_request.merged) return;

  // Look for issue references in PR body and branch name
  const issueRefs = new Set();

  // Check body for issue references
  const bodyRefs = (pull_request.body || '').match(/#(\d+)/g) || [];
  bodyRefs.forEach((ref) => issueRefs.add(parseInt(ref.substring(1))));

  // Check if PR closes/fixes issues
  const closingKeywords = /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;
  let match;
  while ((match = closingKeywords.exec(pull_request.body || '')) !== null) {
    issueRefs.add(parseInt(match[1]));
  }

  for (const issueNumber of issueRefs) {
    // We need to find the ticket linked to this issue number in this repo
    // This requires a more complex query - for now, skip if we can't find it
    // In production, you'd want to search by repo + issue number
  }

  // Also check for ticket references directly in PR
  const ticketRefs = extractTicketReferences(pull_request.body || '');
  for (const ticketId of ticketRefs) {
    try {
      let actionText;
      let details = null;
      if (action === 'opened') {
        actionText = 'Pull Request Opened';
      } else if (pull_request.merged) {
        actionText = 'Pull Request Merged';
        details = '🎉 This pull request was successfully merged!';
      } else {
        actionText = 'Pull Request Closed';
        details = 'Closed without merging';
      }

      const message = hubspot.formatGitSpotNote(actionText, {
        issueNumber: pull_request.number,
        issueTitle: pull_request.title,
        issueUrl: pull_request.html_url,
        details,
      });

      await hubspot.createTicketNote(ticketId, message);
    } catch (err) {
      console.error(`Failed to create note for ticket ${ticketId}:`, err);
    }
  }
}

async function handlePushEvent(payload) {
  const { commits, repository } = payload;

  for (const commit of commits || []) {
    const ticketRefs = extractTicketReferences(commit.message);

    for (const ticketId of ticketRefs) {
      try {
        const shortSha = commit.id.substring(0, 7);
        const firstLine = commit.message.split('\n')[0];
        const filesChanged = commit.modified?.length + commit.added?.length + commit.removed?.length || 0;

        const message = hubspot.formatGitSpotNote('New Commit', {
          issueTitle: `${shortSha}: ${firstLine}`,
          issueUrl: commit.url,
          author: commit.author.name,
          details: `Files changed: ${filesChanged}`,
        });

        await hubspot.createTicketNote(ticketId, message);
      } catch (err) {
        console.error(`Failed to create note for ticket ${ticketId}:`, err);
      }
    }
  }
}

async function handleInstallationEvent(payload) {
  const { action, installation } = payload;

  if (action === 'created') {
    await firestore.saveInstallation(installation);
    console.log(`GitHub App installed: ${installation.account.login}`);
  } else if (action === 'deleted') {
    console.log(`GitHub App uninstalled: ${installation.account.login}`);
  }
}

// HubSpot Event Handlers
async function handleTicketCreation(event) {
  const { objectId } = event;
  console.log(`New ticket created: ${objectId}`);
  // Future: Auto-create GitHub issues based on rules
}

async function handleTicketPropertyChange(event) {
  const { objectId, propertyName, propertyValue } = event;
  console.log(`Ticket ${objectId}: ${propertyName} = ${propertyValue}`);
  // Future: Sync certain properties to linked issues
}

async function handleEngagementCreation(event) {
  // Handle new notes/engagements to sync to GitHub
  const { objectId, properties } = event;

  // Skip if this is a Git-Spot generated note (check both old and new formats)
  const noteBody = properties?.hs_note_body || '';
  if (noteBody.includes('<strong>Git-Spot internal only note') || noteBody.includes('**Git-Spot internal only note') || noteBody.includes('## Git-Spot') || noteBody.includes('[GitSpot]') || noteBody.includes('[Git-Spot]')) return;

  // Future: Sync notes to linked GitHub issues
}

// Utility functions
function extractTicketReferences(text) {
  const pattern = /\[?TICKET[- ]?(\d+)\]?/gi;
  const matches = [];
  let match;

  while ((match = pattern.exec(text)) !== null) {
    matches.push(match[1]);
  }

  return matches;
}

module.exports = app;
