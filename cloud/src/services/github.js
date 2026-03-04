const { App, Octokit } = require('octokit');
const { getSecrets } = require('./secrets');

let githubApp = null;
let githubAppCredentials = null;

/**
 * Get an Octokit instance authenticated with a user's personal access token
 * @param {string} accessToken - User's GitHub OAuth access token
 * @returns {Octokit}
 */
function getUserOctokit(accessToken) {
  return new Octokit({
    auth: accessToken,
  });
}

/**
 * Initialize the GitHub App with credentials from Secret Manager
 * @returns {Promise<App>}
 */
async function initializeGitHubApp() {
  const secrets = await getSecrets();

  const appId = secrets['hubspot-github-app-id'];
  const privateKey = secrets['hubspot-github-private-key'];
  const webhookSecret = secrets['hubspot-github-webhook-secret'];

  if (!appId || !privateKey) {
    throw new Error('GitHub App credentials not configured in Secret Manager');
  }

  // Check if credentials have changed (cache invalidation)
  const newCredentials = `${appId}:${privateKey.substring(0, 50)}`;
  if (githubApp && githubAppCredentials === newCredentials) {
    return githubApp;
  }

  githubApp = new App({
    appId,
    privateKey,
    webhooks: {
      secret: webhookSecret,
    },
  });

  githubAppCredentials = newCredentials;
  return githubApp;
}

/**
 * Get an authenticated Octokit instance for a specific installation
 * @param {number} installationId - The GitHub App installation ID
 * @returns {Promise<Octokit>}
 */
async function getInstallationOctokit(installationId) {
  const app = await initializeGitHubApp();
  const octokit = await app.getInstallationOctokit(installationId);
  return octokit;
}

/**
 * Get all repositories accessible to an installation
 * @param {number} installationId
 * @returns {Promise<Array>}
 */
async function getInstallationRepositories(installationId) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.request('GET /installation/repositories', {
    per_page: 100,
  });
  return data.repositories;
}

/**
 * Create a GitHub issue
 * @param {number} installationId
 * @param {string} owner - Repository owner
 * @param {string} repo - Repository name
 * @param {Object} issueData - Issue creation data
 * @returns {Promise<Object>}
 */
async function createIssue(installationId, owner, repo, issueData) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.create({
    owner,
    repo,
    title: issueData.title,
    body: issueData.body,
    labels: issueData.labels,
    assignees: issueData.assignees,
    milestone: issueData.milestone,
  });
  return data;
}

/**
 * Get a GitHub issue by number
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @returns {Promise<Object>}
 */
async function getIssue(installationId, owner, repo, issueNumber) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.get({
    owner,
    repo,
    issue_number: issueNumber,
  });
  return data;
}

/**
 * Search for issues in a repository
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {string} query
 * @returns {Promise<Array>}
 */
async function searchIssues(installationId, owner, repo, query) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.search.issuesAndPullRequests({
    q: `${query} repo:${owner}/${repo} is:issue`,
    per_page: 20,
  });
  return data.items;
}

/**
 * Get repository labels
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<Array>}
 */
async function getRepoLabels(installationId, owner, repo) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.listLabelsForRepo({
    owner,
    repo,
    per_page: 100,
  });
  return data;
}

/**
 * Get repository collaborators (for assignees)
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<Array>}
 */
async function getRepoCollaborators(installationId, owner, repo) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.repos.listCollaborators({
    owner,
    repo,
    per_page: 100,
  });
  return data;
}

/**
 * Get repository milestones
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<Array>}
 */
async function getRepoMilestones(installationId, owner, repo) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.listMilestones({
    owner,
    repo,
    state: 'open',
    per_page: 100,
  });
  return data;
}

/**
 * Get commits that reference a ticket
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {string} ticketRef - Ticket reference to search for
 * @returns {Promise<Array>}
 */
async function searchCommits(installationId, owner, repo, ticketRef) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.search.commits({
    q: `${ticketRef} repo:${owner}/${repo}`,
    per_page: 50,
  });
  return data.items;
}

/**
 * Get pull requests linked to an issue
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @returns {Promise<Array>}
 */
async function getLinkedPullRequests(installationId, owner, repo, issueNumber) {
  const octokit = await getInstallationOctokit(installationId);

  // Use the timeline API to find linked PRs
  const { data } = await octokit.rest.issues.listEventsForTimeline({
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  });

  // Filter for cross-referenced PRs
  const prEvents = data.filter(
    (event) => event.event === 'cross-referenced' && event.source?.issue?.pull_request
  );

  // Get full PR details
  const prs = await Promise.all(
    prEvents.map(async (event) => {
      const prNumber = event.source.issue.number;
      const { data: pr } = await octokit.rest.pulls.get({
        owner,
        repo,
        pull_number: prNumber,
      });
      return pr;
    })
  );

  return prs;
}

/**
 * Create a comment on an issue
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @param {string} body
 * @returns {Promise<Object>}
 */
async function createIssueComment(installationId, owner, repo, issueNumber, body) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body,
  });
  return data;
}

/**
 * Get comments on an issue
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @returns {Promise<Array>}
 */
async function getIssueComments(installationId, owner, repo, issueNumber) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.listComments({
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  return data;
}

/**
 * List issues in a repository
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {string} state - 'open', 'closed', or 'all'
 * @returns {Promise<Array>}
 */
async function listIssues(installationId, owner, repo, state = 'open') {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.listForRepo({
    owner,
    repo,
    state,
    per_page: 100,
    sort: 'updated',
    direction: 'desc',
  });
  // Filter out pull requests (GitHub API returns PRs as issues)
  return data.filter((issue) => !issue.pull_request);
}

/**
 * Close a GitHub issue
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @returns {Promise<Object>}
 */
async function closeIssue(installationId, owner, repo, issueNumber) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.update({
    owner,
    repo,
    issue_number: issueNumber,
    state: 'closed',
  });
  return data;
}

/**
 * Reopen a GitHub issue
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @returns {Promise<Object>}
 */
async function reopenIssue(installationId, owner, repo, issueNumber) {
  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.update({
    owner,
    repo,
    issue_number: issueNumber,
    state: 'open',
  });
  return data;
}

/**
 * Add labels to an issue
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @param {number} issueNumber
 * @param {string[]} labels - Array of label names to add
 * @returns {Promise<Array>}
 */
async function addLabelsToIssue(installationId, owner, repo, issueNumber, labels) {
  if (!labels || labels.length === 0) return [];

  const octokit = await getInstallationOctokit(installationId);
  const { data } = await octokit.rest.issues.addLabels({
    owner,
    repo,
    issue_number: issueNumber,
    labels,
  });
  return data;
}

/**
 * Get GitHub Projects linked to a repository
 * Fetches both Projects v2 (GraphQL) and Classic Projects (REST API)
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<Array>}
 */
async function getRepoProjects(installationId, owner, repo) {
  const octokit = await getInstallationOctokit(installationId);
  let allProjects = [];

  console.log(`getRepoProjects called for ${owner}/${repo}`);

  // 1. Try to get classic projects (REST API) - requires inertia preview header
  const headers = { accept: 'application/vnd.github.inertia-preview+json' };

  try {
    const { data: classicProjects } = await octokit.rest.projects.listForRepo({
      owner,
      repo,
      state: 'open',
      per_page: 20,
      headers,
    });
    console.log(`Found ${classicProjects.length} classic repo projects`);
    allProjects = allProjects.concat(
      classicProjects.map((p) => ({
        id: String(p.id),
        title: p.name,
        number: p.number,
        url: p.html_url,
        type: 'classic',
      }))
    );
  } catch (err) {
    console.log('Error fetching classic repo projects:', err.message);
  }

  // 2. Try to get org/user classic projects
  try {
    // Try org first
    const { data: orgClassicProjects } = await octokit.rest.projects.listForOrg({
      org: owner,
      state: 'open',
      per_page: 20,
      headers,
    });
    console.log(`Found ${orgClassicProjects.length} classic org projects`);
    allProjects = allProjects.concat(
      orgClassicProjects.map((p) => ({
        id: String(p.id),
        title: p.name,
        number: p.number,
        url: p.html_url,
        type: 'classic',
      }))
    );
  } catch (err) {
    // Try user projects if org fails
    try {
      const { data: userClassicProjects } = await octokit.rest.projects.listForUser({
        username: owner,
        state: 'open',
        per_page: 20,
        headers,
      });
      console.log(`Found ${userClassicProjects.length} classic user projects`);
      allProjects = allProjects.concat(
        userClassicProjects.map((p) => ({
          id: String(p.id),
          title: p.name,
          number: p.number,
          url: p.html_url,
          type: 'classic',
        }))
      );
    } catch (userErr) {
      console.log('Error fetching classic user projects:', userErr.message);
    }
  }

  // 3. Try Projects v2 (GraphQL) - query projects linked to the repository
  // This query finds ALL projects (repo, org, or user level) that have this repository linked
  const repoProjectsQuery = `
    query($owner: String!, $repo: String!) {
      repository(owner: $owner, name: $repo) {
        projectsV2(first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) {
          nodes {
            id
            title
            number
            closed
            url
          }
        }
      }
    }
  `;

  try {
    const repoResult = await octokit.graphql(repoProjectsQuery, { owner, repo });
    const repoProjects = repoResult.repository?.projectsV2?.nodes || [];
    console.log(`Found ${repoProjects.length} v2 projects linked to repo`);
    allProjects = allProjects.concat(
      repoProjects.filter((p) => !p.closed).map((p) => ({ ...p, type: 'v2' }))
    );
  } catch (err) {
    console.log('Error fetching v2 repo projects:', err.message);
    // Check if this is a permission error
    if (err.message && err.message.includes('Resource not accessible')) {
      console.log('PERMISSION ERROR: The GitHub App may not have "Projects" read permission enabled.');
    }
  }

  // 4. Try Projects v2 - owner level (org or user)
  const orgQuery = `
    query($owner: String!) {
      organization(login: $owner) {
        projectsV2(first: 20, orderBy: {field: UPDATED_AT, direction: DESC}) {
          nodes {
            id
            title
            number
            closed
            url
          }
        }
      }
    }
  `;

  try {
    const orgResult = await octokit.graphql(orgQuery, { owner });
    const orgProjects = orgResult.organization?.projectsV2?.nodes || [];
    console.log(`Found ${orgProjects.length} v2 org projects`);
    allProjects = allProjects.concat(
      orgProjects.filter((p) => !p.closed).map((p) => ({ ...p, type: 'v2' }))
    );
  } catch (err) {
    console.log('Org query failed, trying user query:', err.message);
    // Try user query - for personal accounts
    const userQuery = `
      query($owner: String!) {
        user(login: $owner) {
          projectsV2(first: 20) {
            nodes {
              id
              title
              number
              closed
              url
            }
          }
        }
      }
    `;
    try {
      const userResult = await octokit.graphql(userQuery, { owner });
      const userProjects = userResult.user?.projectsV2?.nodes || [];
      console.log(`Found ${userProjects.length} v2 user projects`);
      allProjects = allProjects.concat(
        userProjects.filter((p) => !p.closed).map((p) => ({ ...p, type: 'v2' }))
      );
    } catch (userErr) {
      console.log('Error fetching v2 user projects:', userErr.message);
    }
  }

  // 5. CRITICAL: Scan ALL repositories the app has access to for linked projects
  // This is essential for finding user-owned projects linked to ANY repo
  try {
    console.log('Scanning all accessible repositories for linked projects...');
    const repos = await getInstallationRepositories(installationId);
    console.log(`Checking ${repos.length} repositories for linked projects`);

    const repoProjectsQuery2 = `
      query($repoOwner: String!, $repoName: String!) {
        repository(owner: $repoOwner, name: $repoName) {
          projectsV2(first: 50) {
            nodes {
              id
              title
              number
              closed
              url
              owner {
                ... on User {
                  login
                }
                ... on Organization {
                  login
                }
              }
            }
          }
        }
      }
    `;

    for (const r of repos) {
      try {
        const result = await octokit.graphql(repoProjectsQuery2, {
          repoOwner: r.owner.login,
          repoName: r.name,
        });
        const projects = result.repository?.projectsV2?.nodes || [];
        if (projects.length > 0) {
          console.log(`Repo ${r.full_name} has ${projects.length} linked projects`);
          allProjects = allProjects.concat(
            projects.filter((p) => !p.closed).map((p) => ({
              ...p,
              type: 'v2',
              linkedRepo: r.full_name,
            }))
          );
        }
      } catch (repoErr) {
        // Silently skip repos we can't query
      }
    }
  } catch (scanErr) {
    console.log('Error scanning repositories for projects:', scanErr.message);
  }

  // 6. Also try to get projects using the viewer context (the authenticated app)
  const viewerQuery = `
    query {
      viewer {
        projectsV2(first: 20) {
          nodes {
            id
            title
            number
            closed
            url
          }
        }
      }
    }
  `;

  try {
    const viewerResult = await octokit.graphql(viewerQuery);
    const viewerProjects = viewerResult.viewer?.projectsV2?.nodes || [];
    console.log(`Found ${viewerProjects.length} v2 viewer projects`);
    allProjects = allProjects.concat(
      viewerProjects.filter((p) => !p.closed).map((p) => ({ ...p, type: 'v2' }))
    );
  } catch (viewerErr) {
    console.log('Error fetching viewer projects:', viewerErr.message);
  }

  // 7. Try querying user projects with recentProjects field
  const recentProjectsQuery = `
    query($owner: String!) {
      user(login: $owner) {
        login
        projectsV2(first: 20, query: "") {
          totalCount
          nodes {
            id
            title
            number
            closed
            url
            public
          }
        }
      }
    }
  `;

  try {
    const recentResult = await octokit.graphql(recentProjectsQuery, { owner });
    const recentProjects = recentResult.user?.projectsV2?.nodes || [];
    console.log(`Found ${recentProjects.length} recent user projects (total: ${recentResult.user?.projectsV2?.totalCount})`);
    allProjects = allProjects.concat(
      recentProjects.filter((p) => !p.closed).map((p) => ({ ...p, type: 'v2' }))
    );
  } catch (recentErr) {
    console.log('Error fetching recent user projects:', recentErr.message);
  }

  // Deduplicate by id
  const seen = new Set();
  const deduped = allProjects.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });

  console.log(`Total unique projects found: ${deduped.length}`);
  return deduped;
}

/**
 * Get a specific project by owner and project number
 * This is useful for fetching projects by URL (e.g., https://github.com/users/owner/projects/2)
 * @param {number} installationId
 * @param {string} owner - The owner (user or org)
 * @param {number} projectNumber - The project number from the URL
 * @returns {Promise<Object|null>}
 */
async function getProjectByNumber(installationId, owner, projectNumber) {
  const octokit = await getInstallationOctokit(installationId);

  // Per GitHub docs: https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects
  // Use organization(login:) for org projects and user(login:) for user projects

  // Try org first
  const orgQuery = `
    query($owner: String!, $number: Int!) {
      organization(login: $owner) {
        projectV2(number: $number) {
          id
          title
          number
          closed
          url
        }
      }
    }
  `;

  try {
    const orgResult = await octokit.graphql(orgQuery, { owner, number: projectNumber });
    const project = orgResult.organization?.projectV2;
    if (project) {
      console.log(`Found org project: ${project.title}`);
      return { ...project, type: 'v2' };
    }
  } catch (err) {
    console.log(`Org project query failed: ${err.message}`);
  }

  // Try user query
  const userQuery = `
    query($owner: String!, $number: Int!) {
      user(login: $owner) {
        projectV2(number: $number) {
          id
          title
          number
          closed
          url
        }
      }
    }
  `;

  try {
    const userResult = await octokit.graphql(userQuery, { owner, number: projectNumber });
    const project = userResult.user?.projectV2;
    if (project) {
      console.log(`Found user project: ${project.title}`);
      return { ...project, type: 'v2' };
    }
  } catch (err) {
    console.log(`User project query failed: ${err.message}`);
  }

  // Try searching for the project by iterating through repos we have access to
  // This can find projects linked to repos the app has access to
  // Note: A project owned by user X can be linked to a repo owned by org Y,
  // so we check ALL repos, not just those matching the project owner
  try {
    console.log(`Trying to find project #${projectNumber} via repository links...`);
    const repos = await getInstallationRepositories(installationId);
    console.log(`Checking ${repos.length} repositories for linked projects...`);

    for (const repo of repos) {
      const repoProjectsQuery = `
        query($repoOwner: String!, $repoName: String!) {
          repository(owner: $repoOwner, name: $repoName) {
            projectsV2(first: 50) {
              nodes {
                id
                title
                number
                closed
                url
                owner {
                  ... on User {
                    login
                  }
                  ... on Organization {
                    login
                  }
                }
              }
            }
          }
        }
      `;

      try {
        const result = await octokit.graphql(repoProjectsQuery, {
          repoOwner: repo.owner.login,
          repoName: repo.name,
        });
        const projects = result.repository?.projectsV2?.nodes || [];

        if (projects.length > 0) {
          console.log(`Repo ${repo.full_name} has ${projects.length} linked projects:`,
            projects.map((p) => `#${p.number} "${p.title}" (owner: ${p.owner?.login})`).join(', ')
          );
        }

        // Match by project number AND owner (from the URL)
        const match = projects.find((p) => {
          const projectOwner = p.owner?.login?.toLowerCase();
          return p.number === projectNumber &&
                 !p.closed &&
                 projectOwner === owner.toLowerCase();
        });

        if (match) {
          console.log(`Found project via repo ${repo.full_name}: ${match.title}`);
          return { ...match, type: 'v2' };
        }
      } catch (repoErr) {
        console.log(`Error checking repo ${repo.full_name}:`, repoErr.message);
      }
    }
  } catch (searchErr) {
    console.log(`Project search via repos failed: ${searchErr.message}`);
  }

  // Log helpful info about permissions
  // Note: GitHub Apps need "Projects" permission (read/write) and for user-owned
  // projects, the app typically needs the project to be linked to a repo it has access to
  console.log(`Project ${owner}/projects/${projectNumber} not accessible.`);
  console.log(`For GitHub Apps to access user projects, the project must be linked to a repository the app has access to.`);

  return null;
}

/**
 * Get issue templates from a repository
 * GitHub stores templates in .github/ISSUE_TEMPLATE/ as YAML/markdown files
 * @param {number} installationId
 * @param {string} owner
 * @param {string} repo
 * @returns {Promise<Array>}
 */
async function getIssueTemplates(installationId, owner, repo) {
  const octokit = await getInstallationOctokit(installationId);
  const templates = [];

  try {
    // Try to get contents of .github/ISSUE_TEMPLATE directory
    const { data: contents } = await octokit.rest.repos.getContent({
      owner,
      repo,
      path: '.github/ISSUE_TEMPLATE',
    });

    if (Array.isArray(contents)) {
      // Filter for template files (yaml, yml, md) but exclude config.yml
      const templateFiles = contents.filter(
        (file) => file.type === 'file' &&
          /\.(ya?ml|md)$/i.test(file.name) &&
          file.name.toLowerCase() !== 'config.yml'
      );

      // Fetch each template file
      for (const file of templateFiles) {
        try {
          const { data: fileData } = await octokit.rest.repos.getContent({
            owner,
            repo,
            path: file.path,
          });

          if (fileData.content) {
            const content = Buffer.from(fileData.content, 'base64').toString('utf-8');
            const parsed = parseIssueTemplate(content, file.name);
            if (parsed) {
              templates.push({
                ...parsed,
                source: 'github',
                path: file.path,
                repository: `${owner}/${repo}`,
              });
            }
          }
        } catch (fileErr) {
          console.log(`Error fetching template file ${file.name}:`, fileErr.message);
        }
      }
    }
  } catch (err) {
    // Directory might not exist, which is fine
    if (err.status !== 404) {
      console.log('Error fetching issue templates:', err.message);
    }
  }

  // Also check for single ISSUE_TEMPLATE.md file (legacy format)
  try {
    const { data: legacyTemplate } = await octokit.rest.repos.getContent({
      owner,
      repo,
      path: '.github/ISSUE_TEMPLATE.md',
    });

    if (legacyTemplate.content) {
      const content = Buffer.from(legacyTemplate.content, 'base64').toString('utf-8');
      templates.push({
        name: 'Default Template',
        title: '',
        body: content,
        labels: [],
        assignees: [],
        source: 'github',
        path: '.github/ISSUE_TEMPLATE.md',
        repository: `${owner}/${repo}`,
      });
    }
  } catch (err) {
    // Legacy template might not exist, which is fine
  }

  return templates;
}

/**
 * Parse a GitHub issue template file (YAML frontmatter + markdown body)
 * @param {string} content - Raw file content
 * @param {string} filename - The template filename
 * @returns {Object|null}
 */
function parseIssueTemplate(content, filename) {
  // Check for YAML frontmatter (starts with ---)
  const frontmatterMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);

  if (frontmatterMatch) {
    // Has YAML frontmatter
    const yamlContent = frontmatterMatch[1];
    const bodyContent = frontmatterMatch[2].trim();

    // Simple YAML parsing for the fields we care about
    const name = extractYamlValue(yamlContent, 'name') || filename.replace(/\.(ya?ml|md)$/i, '');
    const title = extractYamlValue(yamlContent, 'title') || '';
    const about = extractYamlValue(yamlContent, 'about') || '';
    const labels = extractYamlArray(yamlContent, 'labels');
    const assignees = extractYamlArray(yamlContent, 'assignees');

    return {
      name,
      title,
      about,
      body: bodyContent,
      labels,
      assignees,
    };
  } else {
    // No frontmatter, treat entire content as body
    return {
      name: filename.replace(/\.(ya?ml|md)$/i, ''),
      title: '',
      about: '',
      body: content.trim(),
      labels: [],
      assignees: [],
    };
  }
}

/**
 * Extract a single value from YAML content
 * @param {string} yaml - YAML content
 * @param {string} key - Key to extract
 * @returns {string}
 */
function extractYamlValue(yaml, key) {
  const regex = new RegExp(`^${key}:\\s*["']?(.+?)["']?\\s*$`, 'm');
  const match = yaml.match(regex);
  return match ? match[1].trim().replace(/^["']|["']$/g, '') : '';
}

/**
 * Extract an array value from YAML content
 * @param {string} yaml - YAML content
 * @param {string} key - Key to extract
 * @returns {string[]}
 */
function extractYamlArray(yaml, key) {
  // Try inline array format: labels: [bug, help wanted]
  const inlineMatch = yaml.match(new RegExp(`^${key}:\\s*\\[([^\\]]+)\\]`, 'm'));
  if (inlineMatch) {
    return inlineMatch[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
  }

  // Try multiline array format:
  // labels:
  //   - bug
  //   - help wanted
  const multilineRegex = new RegExp(`^${key}:\\s*\\n((?:\\s+-\\s+.+\\n?)+)`, 'm');
  const multilineMatch = yaml.match(multilineRegex);
  if (multilineMatch) {
    return multilineMatch[1]
      .split('\n')
      .map((line) => line.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }

  // Try single value format: labels: bug
  const singleMatch = yaml.match(new RegExp(`^${key}:\\s+([^\\[\\n]+)$`, 'm'));
  if (singleMatch) {
    const value = singleMatch[1].trim().replace(/^["']|["']$/g, '');
    return value ? [value] : [];
  }

  return [];
}

/**
 * Add an issue to a GitHub Project (supports both v2 and classic)
 * @param {number} installationId
 * @param {string} projectId - The project ID (numeric string for classic, GraphQL node ID for v2)
 * @param {string} issueNodeId - The GraphQL node ID of the issue
 * @param {number} issueId - The numeric issue ID (for classic projects)
 * @returns {Promise<Object>}
 */
async function addIssueToProject(installationId, projectId, issueNodeId, issueId) {
  const octokit = await getInstallationOctokit(installationId);

  console.log(`addIssueToProject called with: projectId="${projectId}", issueNodeId="${issueNodeId}", issueId=${issueId}`);

  // If projectId is a GitHub URL, we need to look up the actual project node ID first
  if (projectId.startsWith('https://github.com/')) {
    console.log('Project ID is a URL, looking up actual project node ID...');
    const userMatch = projectId.match(/github\.com\/users\/([^/]+)\/projects\/(\d+)/);
    const orgMatch = projectId.match(/github\.com\/orgs\/([^/]+)\/projects\/(\d+)/);
    const match = userMatch || orgMatch;

    if (match) {
      const [, owner, projectNumber] = match;
      const project = await getProjectByNumber(installationId, owner, parseInt(projectNumber));
      if (project && project.id) {
        console.log(`Resolved project URL to node ID: ${project.id}`);
        projectId = project.id;
      } else {
        // Try a direct GraphQL approach to add the issue using project URL info
        console.log('Could not resolve project via lookup, attempting direct add via URL...');
        const directResult = await tryDirectProjectAdd(octokit, owner, parseInt(projectNumber), issueNodeId);
        if (directResult) {
          return directResult;
        }
        throw new Error(`Could not resolve project URL to node ID: ${projectId}. Ensure the project is linked to a repository the GitHub App has access to.`);
      }
    } else {
      throw new Error(`Invalid project URL format: ${projectId}`);
    }
  }

  // Check if this is a classic project (numeric ID) or v2 (GraphQL node ID starting with PVT_)
  const isClassic = /^\d+$/.test(projectId);
  console.log(`Project type: ${isClassic ? 'classic' : 'v2'}, projectId: ${projectId}`);

  if (isClassic) {
    // Classic project: need to get first column and add card
    try {
      // Get project columns
      const { data: columns } = await octokit.rest.projects.listColumns({
        project_id: parseInt(projectId),
      });

      if (columns.length === 0) {
        throw new Error('Project has no columns');
      }

      // Add to the first column
      const { data: card } = await octokit.rest.projects.createCard({
        column_id: columns[0].id,
        content_id: issueId,
        content_type: 'Issue',
      });

      return { id: card.id, type: 'classic' };
    } catch (err) {
      console.error('Error adding issue to classic project:', err.message);
      throw err;
    }
  } else {
    // Projects v2: use GraphQL mutation
    const mutation = `
      mutation($projectId: ID!, $contentId: ID!) {
        addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) {
          item {
            id
          }
        }
      }
    `;

    try {
      const result = await octokit.graphql(mutation, {
        projectId,
        contentId: issueNodeId,
      });
      return { ...result.addProjectV2ItemById?.item, type: 'v2' };
    } catch (err) {
      console.error('Error adding issue to v2 project:', err.message);
      if (err.message && err.message.includes('Could not resolve')) {
        throw new Error(`Cannot add issue to project: The GitHub App may not have write access to this project. Ensure the project is linked to a repository the app can access.`);
      }
      throw err;
    }
  }
}

/**
 * Attempt to add an issue directly to a project using owner/number
 * This is a fallback when getProjectByNumber fails
 * @param {Octokit} octokit
 * @param {string} owner
 * @param {number} projectNumber
 * @param {string} issueNodeId
 * @returns {Promise<Object|null>}
 */
async function tryDirectProjectAdd(octokit, owner, projectNumber, issueNodeId) {
  // Try org first, then user - query for project ID and add issue

  const orgQuery = `
    query($owner: String!, $number: Int!) {
      organization(login: $owner) {
        projectV2(number: $number) {
          id
        }
      }
    }
  `;

  try {
    const orgResult = await octokit.graphql(orgQuery, { owner, number: projectNumber });
    const projectId = orgResult.organization?.projectV2?.id;
    if (projectId) {
      console.log(`Found org project ID via direct query: ${projectId}`);
      const mutation = `
        mutation($projectId: ID!, $contentId: ID!) {
          addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) {
            item { id }
          }
        }
      `;
      const result = await octokit.graphql(mutation, { projectId, contentId: issueNodeId });
      return { ...result.addProjectV2ItemById?.item, type: 'v2' };
    }
  } catch (err) {
    console.log('Direct org project add failed:', err.message);
  }

  const userQuery = `
    query($owner: String!, $number: Int!) {
      user(login: $owner) {
        projectV2(number: $number) {
          id
        }
      }
    }
  `;

  try {
    const userResult = await octokit.graphql(userQuery, { owner, number: projectNumber });
    const projectId = userResult.user?.projectV2?.id;
    if (projectId) {
      console.log(`Found user project ID via direct query: ${projectId}`);
      const mutation = `
        mutation($projectId: ID!, $contentId: ID!) {
          addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) {
            item { id }
          }
        }
      `;
      const result = await octokit.graphql(mutation, { projectId, contentId: issueNodeId });
      return { ...result.addProjectV2ItemById?.item, type: 'v2' };
    }
  } catch (err) {
    console.log('Direct user project add failed:', err.message);
  }

  return null;
}

/**
 * Get all projects accessible to a user via their OAuth token
 * This gives full access to the user's projects without needing repo links
 * @param {string} userAccessToken - User's GitHub OAuth access token
 * @returns {Promise<Array>}
 */
async function getUserProjects(userAccessToken) {
  const octokit = getUserOctokit(userAccessToken);
  let allProjects = [];

  console.log('Fetching projects using user OAuth token...');

  // Query the viewer's projects (the authenticated user)
  const viewerProjectsQuery = `
    query {
      viewer {
        login
        projectsV2(first: 50, orderBy: {field: UPDATED_AT, direction: DESC}) {
          nodes {
            id
            title
            number
            closed
            url
            public
          }
        }
      }
    }
  `;

  try {
    const result = await octokit.graphql(viewerProjectsQuery);
    const viewerLogin = result.viewer?.login;
    const projects = result.viewer?.projectsV2?.nodes || [];
    console.log(`Found ${projects.length} projects for user ${viewerLogin}`);
    allProjects = allProjects.concat(
      projects.filter((p) => !p.closed).map((p) => ({
        ...p,
        type: 'v2',
        owner: viewerLogin,
        source: 'user_oauth',
      }))
    );
  } catch (err) {
    console.log('Error fetching viewer projects:', err.message);
  }

  // Also get projects from orgs the user belongs to
  const userOrgsQuery = `
    query {
      viewer {
        organizations(first: 20) {
          nodes {
            login
            projectsV2(first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) {
              nodes {
                id
                title
                number
                closed
                url
              }
            }
          }
        }
      }
    }
  `;

  try {
    const orgResult = await octokit.graphql(userOrgsQuery);
    const orgs = orgResult.viewer?.organizations?.nodes || [];
    for (const org of orgs) {
      const orgProjects = org.projectsV2?.nodes || [];
      console.log(`Found ${orgProjects.length} projects for org ${org.login}`);
      allProjects = allProjects.concat(
        orgProjects.filter((p) => !p.closed).map((p) => ({
          ...p,
          type: 'v2',
          owner: org.login,
          source: 'user_oauth_org',
        }))
      );
    }
  } catch (err) {
    console.log('Error fetching org projects via user token:', err.message);
  }

  // Deduplicate by id
  const seen = new Set();
  const deduped = allProjects.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });

  console.log(`Total unique user projects found: ${deduped.length}`);
  return deduped;
}

/**
 * Get fields for a GitHub Project v2 (including Status options)
 * @param {string} userAccessToken - User's GitHub OAuth access token
 * @param {string} projectId - Project node ID or URL
 * @returns {Promise<Array>}
 */
async function getProjectFields(userAccessToken, projectId) {
  const octokit = getUserOctokit(userAccessToken);

  console.log(`getProjectFields: projectId="${projectId}"`);

  // If projectId is a URL, resolve it first
  let resolvedProjectId = projectId;
  if (projectId.startsWith('https://github.com/')) {
    const userMatch = projectId.match(/github\.com\/users\/([^/]+)\/projects\/(\d+)/);
    const orgMatch = projectId.match(/github\.com\/orgs\/([^/]+)\/projects\/(\d+)/);
    const match = userMatch || orgMatch;

    if (match) {
      const [, owner, projectNumber] = match;
      const isOrg = !!orgMatch;

      const query = isOrg
        ? `query($owner: String!, $number: Int!) { organization(login: $owner) { projectV2(number: $number) { id } } }`
        : `query($owner: String!, $number: Int!) { user(login: $owner) { projectV2(number: $number) { id } } }`;

      try {
        const result = await octokit.graphql(query, { owner, number: parseInt(projectNumber) });
        resolvedProjectId = isOrg
          ? result.organization?.projectV2?.id
          : result.user?.projectV2?.id;

        if (!resolvedProjectId) {
          throw new Error(`Could not find project: ${owner}/projects/${projectNumber}`);
        }
        console.log(`Resolved project URL to ID: ${resolvedProjectId}`);
      } catch (err) {
        console.error('Error resolving project URL:', err.message);
        throw new Error(`Could not access project fields: ${err.message}`);
      }
    }
  }

  // Query for project fields
  const fieldsQuery = `
    query($projectId: ID!) {
      node(id: $projectId) {
        ... on ProjectV2 {
          fields(first: 50) {
            nodes {
              ... on ProjectV2Field {
                id
                name
                dataType
              }
              ... on ProjectV2IterationField {
                id
                name
                dataType
                configuration {
                  iterations {
                    id
                    title
                    startDate
                    duration
                  }
                }
              }
              ... on ProjectV2SingleSelectField {
                id
                name
                dataType
                options {
                  id
                  name
                  color
                }
              }
            }
          }
        }
      }
    }
  `;

  try {
    const result = await octokit.graphql(fieldsQuery, { projectId: resolvedProjectId });
    const fields = result.node?.fields?.nodes || [];
    console.log(`Found ${fields.length} fields for project`);
    return fields;
  } catch (err) {
    console.error('Error fetching project fields:', err.message);
    throw new Error(`Could not fetch project fields: ${err.message}`);
  }
}

/**
 * Set a field value on a project item
 * @param {string} userAccessToken - User's GitHub OAuth access token
 * @param {string} projectId - Project node ID
 * @param {string} itemId - Project item node ID (returned from addIssueToProject)
 * @param {string} fieldId - Field node ID
 * @param {string} value - Value to set (option ID for single select fields)
 * @param {string} fieldType - Type of field ('SINGLE_SELECT', 'TEXT', 'NUMBER', etc.)
 * @returns {Promise<Object>}
 */
async function setProjectItemFieldValue(userAccessToken, projectId, itemId, fieldId, value, fieldType) {
  const octokit = getUserOctokit(userAccessToken);

  console.log(`setProjectItemFieldValue: projectId="${projectId}", itemId="${itemId}", fieldId="${fieldId}", value="${value}", fieldType="${fieldType}"`);

  // If projectId is a URL, resolve it first
  let resolvedProjectId = projectId;
  if (projectId.startsWith('https://github.com/')) {
    const userMatch = projectId.match(/github\.com\/users\/([^/]+)\/projects\/(\d+)/);
    const orgMatch = projectId.match(/github\.com\/orgs\/([^/]+)\/projects\/(\d+)/);
    const match = userMatch || orgMatch;

    if (match) {
      const [, owner, projectNumber] = match;
      const isOrg = !!orgMatch;

      const query = isOrg
        ? `query($owner: String!, $number: Int!) { organization(login: $owner) { projectV2(number: $number) { id } } }`
        : `query($owner: String!, $number: Int!) { user(login: $owner) { projectV2(number: $number) { id } } }`;

      try {
        const result = await octokit.graphql(query, { owner, number: parseInt(projectNumber) });
        resolvedProjectId = isOrg
          ? result.organization?.projectV2?.id
          : result.user?.projectV2?.id;

        if (!resolvedProjectId) {
          throw new Error(`Could not find project: ${owner}/projects/${projectNumber}`);
        }
      } catch (err) {
        console.error('Error resolving project URL:', err.message);
        throw new Error(`Could not access project: ${err.message}`);
      }
    }
  }

  // Build the value input based on field type
  let valueInput;
  switch (fieldType) {
    case 'SINGLE_SELECT':
      valueInput = { singleSelectOptionId: value };
      break;
    case 'TEXT':
      valueInput = { text: value };
      break;
    case 'NUMBER':
      valueInput = { number: parseFloat(value) };
      break;
    case 'DATE':
      valueInput = { date: value };
      break;
    case 'ITERATION':
      valueInput = { iterationId: value };
      break;
    default:
      throw new Error(`Unsupported field type: ${fieldType}`);
  }

  const mutation = `
    mutation($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: ProjectV2FieldValue!) {
      updateProjectV2ItemFieldValue(input: {
        projectId: $projectId
        itemId: $itemId
        fieldId: $fieldId
        value: $value
      }) {
        projectV2Item {
          id
        }
      }
    }
  `;

  try {
    const result = await octokit.graphql(mutation, {
      projectId: resolvedProjectId,
      itemId,
      fieldId,
      value: valueInput,
    });
    console.log('Successfully set field value');
    return result.updateProjectV2ItemFieldValue?.projectV2Item;
  } catch (err) {
    console.error('Error setting project item field value:', err.message);
    throw new Error(`Could not set field value: ${err.message}`);
  }
}

/**
 * Add an issue to a project using user's OAuth token
 * @param {string} userAccessToken - User's GitHub OAuth access token
 * @param {string} projectId - Project node ID or URL
 * @param {string} issueNodeId - Issue node ID
 * @returns {Promise<Object>}
 */
async function addIssueToProjectWithUserToken(userAccessToken, projectId, issueNodeId) {
  const octokit = getUserOctokit(userAccessToken);

  console.log(`addIssueToProjectWithUserToken: projectId="${projectId}", issueNodeId="${issueNodeId}"`);

  // If projectId is a URL, resolve it first
  if (projectId.startsWith('https://github.com/')) {
    const userMatch = projectId.match(/github\.com\/users\/([^/]+)\/projects\/(\d+)/);
    const orgMatch = projectId.match(/github\.com\/orgs\/([^/]+)\/projects\/(\d+)/);
    const match = userMatch || orgMatch;

    if (match) {
      const [, owner, projectNumber] = match;
      const isOrg = !!orgMatch;

      // Query for the project ID
      const query = isOrg
        ? `query($owner: String!, $number: Int!) { organization(login: $owner) { projectV2(number: $number) { id } } }`
        : `query($owner: String!, $number: Int!) { user(login: $owner) { projectV2(number: $number) { id } } }`;

      try {
        const result = await octokit.graphql(query, { owner, number: parseInt(projectNumber) });
        const resolvedId = isOrg
          ? result.organization?.projectV2?.id
          : result.user?.projectV2?.id;

        if (resolvedId) {
          projectId = resolvedId;
          console.log(`Resolved project URL to ID: ${projectId}`);
        } else {
          throw new Error(`Could not find project: ${owner}/projects/${projectNumber}`);
        }
      } catch (err) {
        console.error('Error resolving project URL:', err.message);
        throw new Error(`Could not access project. Make sure you have permission to view it.`);
      }
    }
  }

  // Add issue to project
  const mutation = `
    mutation($projectId: ID!, $contentId: ID!) {
      addProjectV2ItemById(input: {projectId: $projectId, contentId: $contentId}) {
        item {
          id
        }
      }
    }
  `;

  try {
    const result = await octokit.graphql(mutation, {
      projectId,
      contentId: issueNodeId,
    });
    console.log('Successfully added issue to project via user token');
    return { ...result.addProjectV2ItemById?.item, type: 'v2' };
  } catch (err) {
    console.error('Error adding issue to project with user token:', err.message);
    throw new Error(`Failed to add issue to project: ${err.message}`);
  }
}

module.exports = {
  initializeGitHubApp,
  getInstallationOctokit,
  getUserOctokit,
  getInstallationRepositories,
  createIssue,
  getIssue,
  listIssues,
  searchIssues,
  getRepoLabels,
  getRepoCollaborators,
  getRepoMilestones,
  getRepoProjects,
  getProjectByNumber,
  getIssueTemplates,
  searchCommits,
  getLinkedPullRequests,
  createIssueComment,
  getIssueComments,
  addLabelsToIssue,
  closeIssue,
  reopenIssue,
  addIssueToProject,
  getUserProjects,
  getProjectFields,
  setProjectItemFieldValue,
  addIssueToProjectWithUserToken,
};
