const express = require('express');
const router = express.Router();

const github = require('../services/github');
const firestore = require('../services/firestore');
const hubspot = require('../services/hubspot');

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
 * GET /api/tickets/:ticketId/github
 * Get all GitHub data linked to a ticket
 */
router.get('/:ticketId/github', async (req, res, next) => {
  try {
    const { ticketId } = req.params;
    const startTime = Date.now();

    console.log(`[GET /:ticketId/github] Fetching data for ticket ${ticketId}`);

    // Get installation
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    console.log(`[GET /:ticketId/github] Got installation in ${Date.now() - startTime}ms`);

    // Get linked issues from Firestore
    const linkedIssues = await firestore.getLinkedIssues(ticketId);
    console.log(`[GET /:ticketId/github] Found ${linkedIssues.length} linked issues in ${Date.now() - startTime}ms`);

    // Return cached data from Firestore immediately instead of fetching from GitHub
    // This avoids N API calls that cause timeouts with many linked issues
    const issues = linkedIssues.map((link) => ({
      id: link.issueId,
      number: link.issueNumber,
      title: link.title,
      state: link.state,
      html_url: link.html_url,
      repository: link.repository || `${link.owner}/${link.repo}`,
      labels: link.labels || [],
      assignees: link.assignees || [],
      // Mark as cached so frontend knows this is from Firestore
      _cached: true,
    }));

    console.log(`[GET /:ticketId/github] Mapped issues in ${Date.now() - startTime}ms`);

    // Fetch repositories in parallel - this is a single API call
    const freshRepos = await github.getInstallationRepositories(installation.installationId);
    const repositories = freshRepos.map((r) => ({
      id: r.id,
      name: r.name,
      full_name: r.full_name,
      owner: r.owner.login,
    }));

    console.log(`[GET /:ticketId/github] Complete in ${Date.now() - startTime}ms`);

    res.json({
      issues,
      repositories,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/tickets/:ticketId/issues
 * Create a new GitHub issue and link it to the ticket
 */
router.post('/:ticketId/issues', async (req, res, next) => {
  try {
    const { ticketId } = req.params;
    const {
      repository,
      title,
      body,
      labels,
      assignees,
      milestone,
      project,
      projectStatus, // { fieldId, optionId } for setting project status
      includeTicketHeader = true,
      attachments = [],
      conversationMode = 'none', // 'none', 'op', 'latest', 'all'
    } = req.body;

    // Get portal/user IDs for settings and token lookup
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';
    const userId = req.query.userId || req.headers['x-hubspot-user-id'];

    // Parse repository
    const [owner, repo] = repository.split('/');

    // Get installation
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    // Get ticket info for context
    const ticket = await hubspot.getTicket(ticketId);

    // Build issue body - start with user-provided body
    let issueBody = body || '';

    // Add conversation content based on mode
    if (conversationMode && conversationMode !== 'none') {
      const conversation = await hubspot.getTicketConversation(ticketId);

      if (conversationMode === 'op' && conversation.originalPost.content) {
        issueBody += `\n\n### Original Ticket Content\n${conversation.originalPost.content}`;
      } else if (conversationMode === 'latest' && conversation.latestMessage) {
        const msg = conversation.latestMessage;
        const typeLabel = msg.type !== 'NOTE' ? `[${msg.type}] ` : '';
        const fromLabel = msg.from ? `From: ${msg.from}\n` : '';
        issueBody += `\n\n### Latest Message from HubSpot\n${typeLabel}${fromLabel}${msg.body}`;
      } else if (conversationMode === 'all') {
        if (conversation.originalPost.content) {
          issueBody += `\n\n### Original Ticket Content\n${conversation.originalPost.content}`;
        }
        if (conversation.allMessages.length > 0) {
          issueBody += '\n\n### Conversation History';
          for (const msg of conversation.allMessages) {
            const date = new Date(msg.timestamp).toLocaleString();
            const typeLabel = msg.type !== 'NOTE' ? `[${msg.type}] ` : '';
            const fromLabel = msg.from ? `From: ${msg.from}\n` : '';
            issueBody += `\n\n**${typeLabel}${date}**\n${fromLabel}${msg.body}`;
          }
        }
      }
    }

    // Optionally include HubSpot ticket header
    if (includeTicketHeader) {
      issueBody = `${issueBody}\n\n---\n_Linked to HubSpot Ticket #${ticketId}: ${ticket.properties.subject}_`;
    }

    // Add attachments section if any are selected
    if (attachments && attachments.length > 0) {
      const attachmentLinks = attachments.map((a) => `- [${a.name}](${a.url})`).join('\n');
      issueBody = `${issueBody}\n\n### Attachments from HubSpot\n${attachmentLinks}`;
    }

    // Create GitHub issue
    const issue = await github.createIssue(installation.installationId, owner, repo, {
      title,
      body: issueBody,
      labels,
      assignees,
      milestone,
    });

    // Add issue to project if specified
    // Skip if it's a manually-added project (starts with "manual:")
    if (project && !project.startsWith('manual:')) {
      try {
        console.log(`Adding issue to project: projectId=${project}, issueNodeId=${issue.node_id}, issueId=${issue.id}`);

        // Try user token first (better project access), fall back to app token
        let projectResult = null;
        let userTokenForStatus = null;

        if (portalId && portalId !== 'default') {
          const userToken = userId
            ? await firestore.getUserToken(portalId, userId)
            : await firestore.getAnyPortalUserToken(portalId);

          if (userToken && userToken.accessToken) {
            userTokenForStatus = userToken; // Save for status update
            try {
              console.log(`Attempting to add issue to project using user token (${userToken.githubLogin})`);
              projectResult = await github.addIssueToProjectWithUserToken(
                userToken.accessToken,
                project,
                issue.node_id
              );
              console.log('Successfully added issue to project via user token:', projectResult);
            } catch (userTokenErr) {
              console.log('User token project add failed, falling back to app token:', userTokenErr.message);
            }
          }
        }

        // Fall back to app installation token if user token didn't work
        if (!projectResult) {
          projectResult = await github.addIssueToProject(installation.installationId, project, issue.node_id, issue.id);
          console.log('Successfully added issue to project via app token:', projectResult);
        }

        // Set project status if specified and we have a project item
        if (projectResult && projectResult.id && projectStatus && projectStatus.fieldId && projectStatus.optionId) {
          try {
            console.log(`Setting project status: fieldId=${projectStatus.fieldId}, optionId=${projectStatus.optionId}`);

            if (userTokenForStatus && userTokenForStatus.accessToken) {
              await github.setProjectItemFieldValue(
                userTokenForStatus.accessToken,
                project,
                projectResult.id,
                projectStatus.fieldId,
                projectStatus.optionId,
                'SINGLE_SELECT'
              );
              console.log('Successfully set project status');
            } else {
              console.log('No user token available for setting project status');
            }
          } catch (statusErr) {
            console.error('Failed to set project status:', statusErr.message);
            // Don't fail the whole request if status set fails
          }
        }
      } catch (projectErr) {
        console.error('Failed to add issue to project:', projectErr.message);
        // Don't fail the whole request if project add fails
      }
    } else if (project) {
      console.log(`Skipping manual project: ${project}`);
    }

    // Link issue to ticket in Firestore (include portalId for settings lookup in webhooks)
    await firestore.linkIssueToTicket(ticketId, {
      id: issue.id,
      number: issue.number,
      owner,
      repo,
      title: issue.title,
      state: issue.state,
      html_url: issue.html_url,
    }, portalId);

    // Notes and events are created by the webhook handler when GitHub sends the 'issues' webhook
    // This ensures a single source of truth for all HubSpot timeline updates

    res.status(201).json({
      success: true,
      issue: {
        ...issue,
        repository,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/tickets/:ticketId/issues
 * Link an existing GitHub issue to a ticket
 */
router.put('/:ticketId/issues', async (req, res, next) => {
  try {
    const { ticketId } = req.params;
    const { issueNumber, repository, labels, attachments = [] } = req.body;

    // Get portal ID for settings lookup
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';

    const [owner, repo] = repository.split('/');

    // Get installation
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    // Get issue details from GitHub
    const issue = await github.getIssue(
      installation.installationId,
      owner,
      repo,
      issueNumber
    );

    // Add labels if provided
    if (labels && labels.length > 0) {
      await github.addLabelsToIssue(
        installation.installationId,
        owner,
        repo,
        issueNumber,
        labels
      );
    }

    // Link issue to ticket (include portalId for settings lookup in webhooks)
    await firestore.linkIssueToTicket(ticketId, {
      id: issue.id,
      number: issue.number,
      owner,
      repo,
      title: issue.title,
      state: issue.state,
      html_url: issue.html_url,
    }, portalId);

    // Build comment with link info and optional attachments
    let commentBody = `This issue has been linked to HubSpot Ticket #${ticketId}`;
    if (attachments && attachments.length > 0) {
      const attachmentLinks = attachments.map((a) => `- [${a.name}](${a.url})`).join('\n');
      commentBody = `${commentBody}\n\n### Attachments from HubSpot\n${attachmentLinks}`;
    }

    // Add comment to GitHub issue about the link
    await github.createIssueComment(
      installation.installationId,
      owner,
      repo,
      issueNumber,
      commentBody
    );

    // Get notification preferences
    const { createNotes, createEvents } = await getNotificationFlags(portalId);

    // Create a note on the ticket (if enabled)
    if (createNotes) {
      const labelsDetail = labels && labels.length > 0 ? `Labels added: ${labels.join(', ')}` : null;
      await hubspot.createTicketNote(
        ticketId,
        hubspot.formatGitSpotNote('Issue Linked', {
          issueNumber: issue.number,
          issueTitle: issue.title,
          issueUrl: issue.html_url,
          repository,
          details: labelsDetail,
        })
      );
    }

    // Send custom event for issue linking (if enabled)
    if (createEvents) {
      await hubspot.sendIssueLinkEvent(ticketId, {
        issueNumber: issue.number,
        issueTitle: issue.title,
        issueUrl: issue.html_url,
        repository,
        createdBy: 'hubspot_user',
      });
    }

    res.json({
      success: true,
      issue: {
        ...issue,
        repository,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/tickets/:ticketId/issues/:issueId
 * Unlink a GitHub issue from a ticket
 */
router.delete('/:ticketId/issues/:issueId', async (req, res, next) => {
  try {
    const { ticketId, issueId } = req.params;

    // Get the link first to get issue details
    const links = await firestore.getLinkedIssues(ticketId);
    const link = links.find((l) => String(l.issueId) === issueId);

    if (!link) {
      return res.status(404).json({
        error: 'Issue link not found',
        code: 'LINK_NOT_FOUND',
      });
    }

    // Remove the link
    await firestore.unlinkIssueFromTicket(ticketId, parseInt(issueId));

    // Get notification preferences using portal ID from the link
    const { createNotes } = await getNotificationFlags(link.portalId);

    // Create a note on the ticket (if enabled)
    if (createNotes) {
      await hubspot.createTicketNote(
        ticketId,
        hubspot.formatGitSpotNote('Issue Unlinked', {
          issueNumber: link.issueNumber,
          issueUrl: link.html_url,
          repository: link.repository,
        })
      );
    }

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/tickets/:ticketId/issues/:issueNumber/state
 * Close or reopen a linked GitHub issue
 */
router.patch('/:ticketId/issues/:issueNumber/state', async (req, res, next) => {
  try {
    const { ticketId, issueNumber } = req.params;
    const { state, repository } = req.body;

    if (!state || !['open', 'closed'].includes(state)) {
      return res.status(400).json({
        error: 'Invalid state. Must be "open" or "closed"',
        code: 'INVALID_STATE',
      });
    }

    if (!repository) {
      return res.status(400).json({
        error: 'Repository is required',
        code: 'MISSING_REPOSITORY',
      });
    }

    const [owner, repo] = repository.split('/');

    // Get installation
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    // Close or reopen the issue
    let issue;
    if (state === 'closed') {
      issue = await github.closeIssue(installation.installationId, owner, repo, parseInt(issueNumber));
    } else {
      issue = await github.reopenIssue(installation.installationId, owner, repo, parseInt(issueNumber));
    }

    // Update the link in Firestore with new state
    await firestore.updateIssueLink(ticketId, issue.id, { state: issue.state });

    // Notes and events are created by the webhook handler when GitHub sends the 'issues' webhook
    // This ensures a single source of truth for all HubSpot timeline updates

    res.json({
      success: true,
      issue: {
        id: issue.id,
        number: issue.number,
        state: issue.state,
        title: issue.title,
        html_url: issue.html_url,
        repository,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/tickets/:ticketId/attachments
 * Get all attachments from the ticket's engagements
 */
router.get('/:ticketId/attachments', async (req, res, next) => {
  try {
    const { ticketId } = req.params;

    const attachments = await hubspot.getTicketAttachments(ticketId);

    res.json({ attachments });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/tickets/:ticketId/conversation
 * Get ticket conversation content (original post + comments)
 */
router.get('/:ticketId/conversation', async (req, res, next) => {
  try {
    const { ticketId } = req.params;

    const conversation = await hubspot.getTicketConversation(ticketId);

    res.json(conversation);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/tickets/:ticketId/comments
 * Get synced comments for a ticket's linked issues
 */
router.get('/:ticketId/comments', async (req, res, next) => {
  try {
    const { ticketId } = req.params;

    // Get installation
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    // Get linked issues
    const linkedIssues = await firestore.getLinkedIssues(ticketId);

    // Get comments from all linked issues
    let allComments = [];
    for (const link of linkedIssues) {
      try {
        const comments = await github.getIssueComments(
          installation.installationId,
          link.owner,
          link.repo,
          link.issueNumber
        );
        allComments = allComments.concat(
          comments.map((c) => ({
            ...c,
            source: 'github',
            issueNumber: link.issueNumber,
            repository: link.repository,
          }))
        );
      } catch (err) {
        // Ignore errors for individual issues
      }
    }

    // Get HubSpot notes
    const hubspotNotes = await hubspot.getTicketNotes(ticketId);

    res.json({
      github: allComments,
      hubspot: hubspotNotes,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/tickets/:ticketId/comments
 * Create a comment that syncs to linked GitHub issues
 */
router.post('/:ticketId/comments', async (req, res, next) => {
  try {
    const { ticketId } = req.params;
    const { content, syncToGithub = true } = req.body;

    // Create note in HubSpot
    const note = await hubspot.createTicketNote(ticketId, content);

    // Sync to GitHub if enabled
    if (syncToGithub) {
      const installation = await firestore.getDefaultInstallation();
      const linkedIssues = await firestore.getLinkedIssues(ticketId);

      for (const link of linkedIssues) {
        try {
          const comment = await github.createIssueComment(
            installation.installationId,
            link.owner,
            link.repo,
            link.issueNumber,
            `**Comment from HubSpot Ticket #${ticketId}:**\n\n${content}`
          );

          // Track the sync
          await firestore.trackCommentSync(note.id, comment.id, 'hubspot_to_github');
        } catch (err) {
          console.error(`Failed to sync comment to issue #${link.issueNumber}:`, err);
        }
      }
    }

    res.status(201).json({
      success: true,
      note,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/tickets/:ticketId/issues/:issueNumber/comments
 * Post a comment to a specific linked GitHub issue
 */
router.post('/:ticketId/issues/:issueNumber/comments', async (req, res, next) => {
  try {
    const { ticketId, issueNumber } = req.params;
    const { content, repository } = req.body;

    if (!content) {
      return res.status(400).json({
        error: 'Comment content is required',
        code: 'MISSING_CONTENT',
      });
    }

    if (!repository) {
      return res.status(400).json({
        error: 'Repository is required',
        code: 'MISSING_REPOSITORY',
      });
    }

    const [owner, repo] = repository.split('/');

    // Get installation
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    // Create comment on GitHub issue
    const comment = await github.createIssueComment(
      installation.installationId,
      owner,
      repo,
      parseInt(issueNumber),
      `**Comment from HubSpot Ticket #${ticketId}:**\n\n${content}`
    );

    // Create note and event in HubSpot to track the outgoing comment
    // This won't come back via webhook since we skip "Comment from HubSpot Ticket" comments
    const repoFullName = `${owner}/${repo}`;
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';
    const { createNotes, createEvents } = await getNotificationFlags(portalId);

    let hubspotNote = null;
    if (createNotes) {
      hubspotNote = await hubspot.createTicketNote(
        ticketId,
        hubspot.formatGitSpotNote('Comment Posted to GitHub', {
          issueNumber: parseInt(issueNumber),
          issueUrl: `https://github.com/${repoFullName}/issues/${issueNumber}`,
          repository: repoFullName,
          details: content,
        })
      );
    }

    // Send custom event for the comment (if enabled)
    if (createEvents) {
      await hubspot.sendIssueCommentEvent(ticketId, {
        issueNumber: parseInt(issueNumber),
        issueUrl: `https://github.com/${repoFullName}/issues/${issueNumber}`,
        repository: repoFullName,
        author: 'HubSpot User',
        commentBody: content,
      });
    }

    // Track the sync
    await firestore.trackCommentSync(hubspotNote?.id || 'no-note', comment.id, 'hubspot_to_github');

    res.status(201).json({
      success: true,
      comment: {
        id: comment.id,
        body: comment.body,
        html_url: comment.html_url,
        user: {
          login: comment.user.login,
          avatar_url: comment.user.avatar_url,
        },
        created_at: comment.created_at,
      },
      hubspotNote,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
