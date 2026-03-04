const express = require('express');
const router = express.Router();

const github = require('../services/github');
const firestore = require('../services/firestore');

/**
 * Helper to get user token from request
 */
async function getUserTokenFromRequest(req) {
  const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'];
  const userId = req.query.userId || req.headers['x-hubspot-user-id'];

  if (!portalId) return null;

  // Try specific user first, then any portal user
  if (userId) {
    const token = await firestore.getUserToken(portalId, userId);
    if (token) return token;
  }

  return firestore.getAnyPortalUserToken(portalId);
}

/**
 * GET /api/repos
 * Get all repositories accessible to the GitHub App installation
 */
router.get('/', async (req, res, next) => {
  try {
    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const repositories = await github.getInstallationRepositories(installation.installationId);

    res.json({
      repositories: repositories.map((repo) => ({
        id: repo.id,
        name: repo.name,
        full_name: repo.full_name,
        owner: repo.owner.login,
        private: repo.private,
        html_url: repo.html_url,
        description: repo.description,
        default_branch: repo.default_branch,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/:owner/:repo/metadata
 * Get repository metadata (labels, collaborators, milestones, projects)
 */
router.get('/:owner/:repo/metadata', async (req, res, next) => {
  try {
    const { owner, repo } = req.params;

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    // Check for user token to enhance project access
    const userToken = await getUserTokenFromRequest(req);

    // If we have a user token, skip the slow app-based project scan
    // The user token gives us direct access to all their projects
    let allProjects = [];
    let userProjectsSource = null;

    // Build the parallel fetch array - always get labels, assignees, milestones
    const fetchPromises = [
      github.getRepoLabels(installation.installationId, owner, repo).catch(() => []),
      github.getRepoCollaborators(installation.installationId, owner, repo).catch(() => []),
      github.getRepoMilestones(installation.installationId, owner, repo).catch(() => []),
    ];

    // If user token available, use fast user projects fetch instead of slow app scan
    if (userToken && userToken.accessToken) {
      fetchPromises.push(github.getUserProjects(userToken.accessToken).catch(() => []));
    } else {
      // No user token - use the slower app-based project scan
      fetchPromises.push(github.getRepoProjects(installation.installationId, owner, repo).catch(() => []));
    }

    const [labels, assignees, milestones, projects] = await Promise.all(fetchPromises);

    if (userToken && userToken.accessToken) {
      allProjects = projects || [];
      userProjectsSource = userToken.githubLogin;
      console.log(`Using ${allProjects.length} projects from user ${userToken.githubLogin} (fast path)`);
    } else {
      allProjects = projects || [];
      console.log(`Using ${allProjects.length} projects from app scan (slow path)`);
    }

    res.json({
      labels: (labels || []).map((l) => ({
        id: l.id,
        name: l.name,
        color: l.color,
        description: l.description,
      })),
      assignees: (assignees || []).map((a) => ({
        id: a.id,
        login: a.login,
        avatar_url: a.avatar_url,
      })),
      milestones: (milestones || []).map((m) => ({
        id: m.id,
        number: m.number,
        title: m.title,
        description: m.description,
        due_on: m.due_on,
      })),
      projects: allProjects.map((p) => ({
        id: p.id,
        title: p.title,
        number: p.number,
        url: p.url,
        source: p.source,
      })),
      _meta: {
        userProjectsFrom: userProjectsSource,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/:owner/:repo/issues
 * List issues in a repository
 */
router.get('/:owner/:repo/issues', async (req, res, next) => {
  try {
    const { owner, repo } = req.params;
    const { state = 'open' } = req.query;

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const issues = await github.listIssues(installation.installationId, owner, repo, state);

    res.json({
      issues: issues.map((issue) => ({
        id: issue.id,
        number: issue.number,
        title: issue.title,
        state: issue.state,
        html_url: issue.html_url,
        labels: issue.labels,
        assignee: issue.assignee,
        created_at: issue.created_at,
        updated_at: issue.updated_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/:owner/:repo/issues/search
 * Search for issues in a repository
 */
router.get('/:owner/:repo/issues/search', async (req, res, next) => {
  try {
    const { owner, repo } = req.params;
    const { q } = req.query;

    if (!q) {
      return res.status(400).json({
        error: 'Search query required',
        code: 'MISSING_QUERY',
      });
    }

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const issues = await github.searchIssues(installation.installationId, owner, repo, q);

    res.json({
      issues: issues.map((issue) => ({
        id: issue.id,
        number: issue.number,
        title: issue.title,
        state: issue.state,
        html_url: issue.html_url,
        labels: issue.labels,
        assignee: issue.assignee,
        created_at: issue.created_at,
        updated_at: issue.updated_at,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/:owner/:repo/issues/:issueNumber
 * Get a specific issue
 */
router.get('/:owner/:repo/issues/:issueNumber', async (req, res, next) => {
  try {
    const { owner, repo, issueNumber } = req.params;

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const issue = await github.getIssue(
      installation.installationId,
      owner,
      repo,
      parseInt(issueNumber)
    );

    res.json({ issue });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/:owner/:repo/issues/:issueNumber/comments
 * Get comments for an issue
 */
router.get('/:owner/:repo/issues/:issueNumber/comments', async (req, res, next) => {
  try {
    const { owner, repo, issueNumber } = req.params;

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const comments = await github.getIssueComments(
      installation.installationId,
      owner,
      repo,
      parseInt(issueNumber)
    );

    res.json({
      comments: comments.map((c) => ({
        id: c.id,
        body: c.body,
        user: {
          login: c.user.login,
          avatar_url: c.user.avatar_url,
        },
        created_at: c.created_at,
        updated_at: c.updated_at,
        html_url: c.html_url,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/:owner/:repo/templates
 * Get GitHub issue templates from the repository's .github/ISSUE_TEMPLATE directory
 */
router.get('/:owner/:repo/templates', async (req, res, next) => {
  try {
    const { owner, repo } = req.params;

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const templates = await github.getIssueTemplates(installation.installationId, owner, repo);

    res.json({ templates });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/projects/fields
 * Get fields for a GitHub Project (including Status options)
 * Query params: projectId (GitHub project node ID or URL)
 */
router.get('/projects/fields', async (req, res, next) => {
  try {
    const { projectId } = req.query;

    if (!projectId) {
      return res.status(400).json({
        error: 'Project ID required',
        code: 'MISSING_PROJECT_ID',
      });
    }

    // User token is required for accessing project fields
    const userToken = await getUserTokenFromRequest(req);
    if (!userToken || !userToken.accessToken) {
      return res.status(401).json({
        error: 'GitHub user authentication required to access project fields',
        code: 'USER_AUTH_REQUIRED',
      });
    }

    const fields = await github.getProjectFields(userToken.accessToken, projectId);

    // Filter to return useful fields (Status, Priority, etc.)
    const usefulFields = fields.filter((f) =>
      f.dataType === 'SINGLE_SELECT' ||
      f.dataType === 'ITERATION' ||
      f.dataType === 'TEXT' ||
      f.dataType === 'NUMBER' ||
      f.dataType === 'DATE'
    );

    res.json({
      fields: usefulFields.map((f) => ({
        id: f.id,
        name: f.name,
        dataType: f.dataType,
        options: f.options || null,
        iterations: f.configuration?.iterations || null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/repos/projects/lookup
 * Lookup a project by its GitHub URL
 * Query params: url (e.g., https://github.com/users/owner/projects/2 or https://github.com/orgs/owner/projects/1)
 */
router.get('/projects/lookup', async (req, res, next) => {
  try {
    const { url } = req.query;

    if (!url) {
      return res.status(400).json({
        error: 'Project URL required',
        code: 'MISSING_URL',
      });
    }

    // Parse the URL to extract owner and project number
    // Formats: https://github.com/users/{owner}/projects/{number}
    //          https://github.com/orgs/{owner}/projects/{number}
    const userMatch = url.match(/github\.com\/users\/([^/]+)\/projects\/(\d+)/);
    const orgMatch = url.match(/github\.com\/orgs\/([^/]+)\/projects\/(\d+)/);

    const match = userMatch || orgMatch;
    if (!match) {
      return res.status(400).json({
        error: 'Invalid project URL format. Expected: https://github.com/users/{owner}/projects/{number} or https://github.com/orgs/{owner}/projects/{number}',
        code: 'INVALID_URL',
      });
    }

    const [, owner, projectNumber] = match;

    const installation = await firestore.getDefaultInstallation();
    if (!installation) {
      return res.status(400).json({
        error: 'GitHub App not installed',
        code: 'NO_INSTALLATION',
      });
    }

    const project = await github.getProjectByNumber(
      installation.installationId,
      owner,
      parseInt(projectNumber)
    );

    if (!project) {
      return res.status(404).json({
        error: 'Project not found. For user projects, link the project to a repository the GitHub App has access to (Project Settings > Link a repository).',
        code: 'PROJECT_NOT_FOUND',
        help: 'https://docs.github.com/en/issues/planning-and-tracking-with-projects/managing-your-project/adding-your-project-to-a-repository',
      });
    }

    res.json({ project });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
