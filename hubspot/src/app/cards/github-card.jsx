import { useState, useEffect } from 'react';
import {
  hubspot,
  Flex,
  Text,
  Button,
  LoadingButton,
  Input,
  Select,
  MultiSelect,
  Checkbox,
  Tile,
  Alert,
  LoadingSpinner,
  Link,
  TextArea,
  EmptyState,
  Tag,
} from '@hubspot/ui-extensions';

// Set this to your deployed Cloud Functions URL before uploading to HubSpot.
// Format: https://us-central1-YOUR_GCP_PROJECT_ID.cloudfunctions.net/git-spot-api
const API_BASE_URL = 'https://us-central1-YOUR_GCP_PROJECT_ID.cloudfunctions.net/git-spot-api';

// Helper function to format file sizes
function formatFileSize(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

hubspot.extend(({ context }) => <GitHubCard context={context} />);

function GitHubCard({ context }) {
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState(null);

  const [linkedIssues, setLinkedIssues] = useState([]);
  const [repositories, setRepositories] = useState([]);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showLinkForm, setShowLinkForm] = useState(false);

  const ticketId = context?.crm?.objectId;
  const portalId = context?.portal?.id || 'default';

  // On mount, fetch data directly
  useEffect(() => {
    if (!ticketId) return;

    // Use a flag to prevent state updates after unmount
    let cancelled = false;

    const fetchData = async () => {
      console.log(`[GitHubCard] Starting fetch for ticket ${ticketId}`);

      try {
        const response = await hubspot.fetch(
          `${API_BASE_URL}/api/tickets/${ticketId}/github`,
          { method: 'GET' }
        );

        // Check if we were cancelled while waiting
        if (cancelled) {
          console.log('[GitHubCard] Fetch cancelled, ignoring response');
          return;
        }

        if (!response.ok) {
          console.error(`[GitHubCard] Response not ok: ${response.status}`);
          setInitialLoading(false);
          return;
        }

        const data = await response.json();
        console.log(`[GitHubCard] Got data:`, { issueCount: data.issues?.length, repoCount: data.repositories?.length });

        // Check again after JSON parsing
        if (cancelled) {
          console.log('[GitHubCard] Cancelled after JSON parse');
          return;
        }

        // Update state
        setLinkedIssues(data.issues || []);
        setRepositories(data.repositories || []);
        setInitialLoading(false);
        console.log('[GitHubCard] State updated successfully');
      } catch (err) {
        console.error('[GitHubCard] Fetch error:', err);
        if (!cancelled) {
          setInitialLoading(false);
        }
      }
    };

    fetchData();

    return () => {
      cancelled = true;
    };
  }, [ticketId]);

  // Cache key for this ticket's linked issues
  const cacheKey = `gitspot_linked_${portalId}_${ticketId}`;

  const fetchLinkedData = async (showLoadingSpinner = true) => {
    if (showLoadingSpinner) {
      setInitialLoading(true);
    }
    setError(null);

    try {
      const response = await hubspot.fetch(`${API_BASE_URL}/api/tickets/${ticketId}/github`, {
        method: 'GET',
      });

      if (!response.ok) {
        throw new Error('Failed to fetch GitHub data');
      }

      const data = await response.json();
      const issues = data.issues || [];
      const repos = data.repositories || [];

      setLinkedIssues(issues);
      setRepositories(repos);

      // Update cache
      try {
        localStorage.setItem(cacheKey, JSON.stringify({
          issues,
          repositories: repos,
          timestamp: Date.now(),
        }));
      } catch (err) {
        console.error('Cache write failed:', err);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setInitialLoading(false);
    }
  };

  // Silent refresh - updates data without showing loading spinner
  const refreshData = () => fetchLinkedData(false);

  if (initialLoading) {
    return (
      <Flex direction="column" align="center" justify="center" gap="sm">
        <LoadingSpinner size="md" />
        <Text>Loading GitHub data...</Text>
      </Flex>
    );
  }

  if (error) {
    return (
      <Alert title="Error loading GitHub data" variant="error">
        <Text>{error}</Text>
        <Button variant="secondary" size="sm" onClick={() => fetchLinkedData(true)}>
          Retry
        </Button>
      </Alert>
    );
  }

  return (
    <IssuesPanel
      issues={linkedIssues}
      repositories={repositories}
      ticketId={ticketId}
      onRefresh={refreshData}
      showCreateForm={showCreateForm}
      setShowCreateForm={setShowCreateForm}
      showLinkForm={showLinkForm}
      setShowLinkForm={setShowLinkForm}
      context={context}
    />
  );
}

function IssuesPanel({
  issues,
  repositories,
  ticketId,
  onRefresh,
  showCreateForm,
  setShowCreateForm,
  showLinkForm,
  setShowLinkForm,
  context,
}) {
  // Shared state
  const [newIssue, setNewIssue] = useState({ repository: '', title: '', body: '' });
  const [repoMetadata, setRepoMetadata] = useState({ labels: [], assignees: [], milestones: [], projects: [] });
  const [loadingMetadata, setLoadingMetadata] = useState(false);

  // Settings state (for default repo and cached metadata)
  const [settings, setSettings] = useState(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  // Create form state
  const [creating, setCreating] = useState(false);
  const [createLabels, setCreateLabels] = useState([]);
  const [createAssignees, setCreateAssignees] = useState([]);
  const [createMilestone, setCreateMilestone] = useState('');
  const [createProject, setCreateProject] = useState('');
  const [projectUrlInput, setProjectUrlInput] = useState('');
  const [showProjectUrlInput, setShowProjectUrlInput] = useState(false);
  const [showManualProjectInput, setShowManualProjectInput] = useState(false);
  const [manualProjectTitle, setManualProjectTitle] = useState('');
  const [lookingUpProject, setLookingUpProject] = useState(false);
  const [projectLookupError, setProjectLookupError] = useState(null);
  const [includeTicketHeader, setIncludeTicketHeader] = useState(true);

  // Project fields state (for Status dropdown)
  const [projectFields, setProjectFields] = useState([]);
  const [loadingProjectFields, setLoadingProjectFields] = useState(false);
  const [createStatus, setCreateStatus] = useState('');

  // Template state
  const [customTemplates, setCustomTemplates] = useState([]);
  const [githubTemplates, setGithubTemplates] = useState([]);
  const [selectedTemplate, setSelectedTemplate] = useState('');

  // Link form state
  const [openIssues, setOpenIssues] = useState([]);
  const [loadingIssues, setLoadingIssues] = useState(false);
  const [selectedIssueId, setSelectedIssueId] = useState('');
  const [selectedLabels, setSelectedLabels] = useState([]);
  const [linking, setLinking] = useState(false);

  // Attachment state
  const [ticketAttachments, setTicketAttachments] = useState([]);
  const [selectedAttachments, setSelectedAttachments] = useState([]);
  const [loadingAttachments, setLoadingAttachments] = useState(false);

  // Conversation content state
  const [conversationMode, setConversationMode] = useState('none'); // 'none', 'op', 'latest', 'all'

  // Comment state (for posting comments to linked issues)
  const [commentingOnIssue, setCommentingOnIssue] = useState(null); // issue number that has comment form open
  const [commentContent, setCommentContent] = useState('');
  const [postingComment, setPostingComment] = useState(false);

  // Loading states for individual issue actions
  const [changingStateFor, setChangingStateFor] = useState(null); // issue number being closed/reopened
  const [unlinkingIssue, setUnlinkingIssue] = useState(null); // issue id being unlinked

  const portalId = context?.portal?.id || 'default';
  const userId = context?.user?.id || 'default';

  // Fetch settings on mount (includes default repo and cached metadata)
  useEffect(() => {
    fetchSettings();
  }, []);

  // When create form opens, apply default repo and project from settings if not already selected
  useEffect(() => {
    if (showCreateForm && settingsLoaded && settings?.defaultRepository && !newIssue.repository) {
      // Pre-select default repository
      setNewIssue((prev) => ({ ...prev, repository: settings.defaultRepository }));

      // Use cached metadata immediately, then silently refresh
      if (settings.cachedRepoMetadata?.repository === settings.defaultRepository) {
        setRepoMetadata({
          labels: settings.cachedRepoMetadata.labels || [],
          assignees: settings.cachedRepoMetadata.assignees || [],
          milestones: settings.cachedRepoMetadata.milestones || [],
          projects: settings.cachedRepoMetadata.projects || [],
        });
        // Use cached GitHub templates if available
        if (settings.cachedRepoMetadata.templates) {
          setGithubTemplates(settings.cachedRepoMetadata.templates);
        }
        // Apply default project if set and fetch its fields
        if (settings.defaultProject) {
          setCreateProject(settings.defaultProject);
          fetchProjectFields(settings.defaultProject);
        }
        // Silently refresh in background (no loading spinner)
        fetchRepoMetadataSilent(settings.defaultRepository);
      } else {
        // No cached metadata, fetch normally
        fetchRepoMetadata(settings.defaultRepository);
        // Also fetch GitHub templates for the default repo
        fetchGithubTemplates(settings.defaultRepository);
        // Apply default project if set and fetch its fields
        if (settings.defaultProject) {
          setCreateProject(settings.defaultProject);
          fetchProjectFields(settings.defaultProject);
        }
      }
    }
  }, [showCreateForm, settingsLoaded]);

  // When link form opens, apply default repo from settings if not already selected
  useEffect(() => {
    if (showLinkForm && settingsLoaded && settings?.defaultRepository && !newIssue.repository) {
      // Pre-select default repository
      setNewIssue((prev) => ({ ...prev, repository: settings.defaultRepository }));

      // Fetch open issues and metadata for the default repo
      fetchRepoDataForLink(settings.defaultRepository);
    }
  }, [showLinkForm, settingsLoaded]);

  // Fetch ticket attachments when create or link form opens
  useEffect(() => {
    if ((showCreateForm || showLinkForm) && ticketAttachments.length === 0) {
      fetchTicketAttachments();
    }
  }, [showCreateForm, showLinkForm]);

  const fetchSettings = async () => {
    try {
      // Fetch settings and custom templates in parallel on mount
      const [settingsResponse, templatesResponse] = await Promise.all([
        hubspot.fetch(`${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`, { method: 'GET' }),
        hubspot.fetch(`${API_BASE_URL}/api/templates?portalId=${encodeURIComponent(portalId)}`, { method: 'GET' }),
      ]);

      if (settingsResponse.ok) {
        const data = await settingsResponse.json();
        setSettings(data.settings || {});
      }

      if (templatesResponse.ok) {
        const data = await templatesResponse.json();
        setCustomTemplates(data.templates || []);
      }
    } catch (err) {
      console.error('Failed to fetch settings:', err);
    } finally {
      setSettingsLoaded(true);
    }
  };

  // Silent metadata refresh (no loading spinner)
  const fetchRepoMetadataSilent = async (repoFullName) => {
    if (!repoFullName) return;

    const [owner, repo] = repoFullName.split('/');
    try {
      // Fetch metadata, GitHub templates, and custom templates in parallel
      // Include portalId and userId so backend can use user's GitHub token for projects
      const [metadataResponse, githubTemplatesResponse, customTemplatesResponse] = await Promise.all([
        hubspot.fetch(`${API_BASE_URL}/api/repos/${owner}/${repo}/metadata?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`, { method: 'GET' }),
        hubspot.fetch(`${API_BASE_URL}/api/repos/${owner}/${repo}/templates`, { method: 'GET' }),
        hubspot.fetch(`${API_BASE_URL}/api/templates?portalId=${encodeURIComponent(portalId)}`, { method: 'GET' }),
      ]);

      const data = await metadataResponse.json();
      setRepoMetadata({
        labels: data.labels || [],
        assignees: data.assignees || [],
        milestones: data.milestones || [],
        projects: data.projects || [],
      });

      const githubTemplatesData = await githubTemplatesResponse.json();
      setGithubTemplates(githubTemplatesData.templates || []);

      const customTemplatesData = await customTemplatesResponse.json();
      setCustomTemplates(customTemplatesData.templates || []);
    } catch (err) {
      // Silent fail - we already have cached data
      console.error('Failed to refresh repo metadata:', err);
    }
  };

  const fetchTicketAttachments = async () => {
    setLoadingAttachments(true);
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/tickets/${ticketId}/attachments`,
        { method: 'GET' }
      );
      if (response.ok) {
        const data = await response.json();
        setTicketAttachments(data.attachments || []);
      }
    } catch (err) {
      console.error('Failed to fetch ticket attachments:', err);
    } finally {
      setLoadingAttachments(false);
    }
  };

  // Fetch GitHub templates when repository changes
  const fetchGithubTemplates = async (repoFullName) => {
    if (!repoFullName) {
      setGithubTemplates([]);
      return;
    }

    const [owner, repo] = repoFullName.split('/');
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/repos/${owner}/${repo}/templates`,
        { method: 'GET' }
      );
      if (response.ok) {
        const data = await response.json();
        setGithubTemplates(data.templates || []);
      }
    } catch (err) {
      console.error('Failed to fetch GitHub templates:', err);
      setGithubTemplates([]);
    }
  };

  // Combined templates for selection
  const allTemplates = [
    ...customTemplates.map((t) => ({ ...t, source: 'custom' })),
    ...githubTemplates.map((t) => ({ ...t, id: `github:${t.path}`, source: 'github' })),
  ];

  const applyTemplate = (templateId) => {
    setSelectedTemplate(templateId);
    const template = allTemplates.find((t) => t.id === templateId);
    if (!template) {
      // Clear template selection
      return;
    }

    // Apply template values with placeholder substitution
    const ticketData = {
      id: ticketId,
      subject: context?.crm?.properties?.subject || '',
      content: context?.crm?.properties?.content || '',
      priority: context?.crm?.properties?.hs_ticket_priority || '',
      status: context?.crm?.properties?.hs_pipeline_stage || '',
      // These would need to be fetched separately for full support
      contact_email: '',
      contact_name: '',
      company_name: '',
      created_date: context?.crm?.properties?.createdate || '',
      url: `https://app.hubspot.com/contacts/${portalId}/ticket/${ticketId}`,
    };

    const replacePlaceholders = (text) => {
      if (!text) return text;
      return text
        .replace(/\{\{ticket\.id\}\}/g, ticketData.id || '')
        .replace(/\{\{ticket\.subject\}\}/g, ticketData.subject || '')
        .replace(/\{\{ticket\.content\}\}/g, ticketData.content || '')
        .replace(/\{\{ticket\.priority\}\}/g, ticketData.priority || '')
        .replace(/\{\{ticket\.status\}\}/g, ticketData.status || '')
        .replace(/\{\{ticket\.contact_email\}\}/g, ticketData.contact_email || '')
        .replace(/\{\{ticket\.contact_name\}\}/g, ticketData.contact_name || '')
        .replace(/\{\{ticket\.company_name\}\}/g, ticketData.company_name || '')
        .replace(/\{\{ticket\.created_date\}\}/g, ticketData.created_date || '')
        .replace(/\{\{ticket\.url\}\}/g, ticketData.url || '');
    };

    setNewIssue({
      ...newIssue,
      title: replacePlaceholders(template.title),
      body: replacePlaceholders(template.body),
      repository: template.repository || newIssue.repository,
    });

    // Apply template labels if they exist
    if (template.labels && template.labels.length > 0) {
      setCreateLabels(template.labels);
    }

    // If template has a default repo and current repo is empty, fetch metadata
    if (template.repository && !newIssue.repository) {
      handleCreateRepoChange(template.repository);
    }
  };

  // Fetch repository metadata (labels, assignees, milestones, projects)
  const fetchRepoMetadata = async (repoFullName) => {
    if (!repoFullName) {
      setRepoMetadata({ labels: [], assignees: [], milestones: [], projects: [] });
      return;
    }

    const [owner, repo] = repoFullName.split('/');
    setLoadingMetadata(true);

    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/repos/${owner}/${repo}/metadata?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
        { method: 'GET' }
      );
      const data = await response.json();
      setRepoMetadata({
        labels: data.labels || [],
        assignees: data.assignees || [],
        milestones: data.milestones || [],
        projects: data.projects || [],
      });
    } catch (err) {
      console.error('Failed to fetch repo metadata:', err);
      setRepoMetadata({ labels: [], assignees: [], milestones: [], projects: [] });
    } finally {
      setLoadingMetadata(false);
    }
  };

  // Fetch open issues and metadata for link form
  const fetchRepoDataForLink = async (repoFullName) => {
    if (!repoFullName) {
      setOpenIssues([]);
      setRepoMetadata({ labels: [], assignees: [], milestones: [], projects: [] });
      return;
    }

    const [owner, repo] = repoFullName.split('/');
    setLoadingIssues(true);
    setLoadingMetadata(true);

    try {
      const [issuesResponse, metadataResponse] = await Promise.all([
        hubspot.fetch(`${API_BASE_URL}/api/repos/${owner}/${repo}/issues?state=open`, { method: 'GET' }),
        hubspot.fetch(`${API_BASE_URL}/api/repos/${owner}/${repo}/metadata?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`, { method: 'GET' }),
      ]);

      const issuesData = await issuesResponse.json();
      setOpenIssues(issuesData.issues || []);

      const metadataData = await metadataResponse.json();
      setRepoMetadata({
        labels: metadataData.labels || [],
        assignees: metadataData.assignees || [],
        milestones: metadataData.milestones || [],
        projects: metadataData.projects || [],
      });
    } catch (err) {
      console.error('Failed to fetch repo data:', err);
      setOpenIssues([]);
      setRepoMetadata({ labels: [], assignees: [], milestones: [], projects: [] });
    } finally {
      setLoadingIssues(false);
      setLoadingMetadata(false);
    }
  };

  const handleCreateRepoChange = (value) => {
    setNewIssue({ ...newIssue, repository: value });
    setCreateLabels([]);
    setCreateAssignees([]);
    setCreateMilestone('');
    setCreateProject('');
    setSelectedTemplate('');
    fetchRepoMetadata(value);
    fetchGithubTemplates(value);
  };

  const handleLinkRepoChange = (value) => {
    setNewIssue({ ...newIssue, repository: value });
    setSelectedIssueId('');
    setSelectedLabels([]);
    fetchRepoDataForLink(value);
  };

  // Manually add a project (when API lookup fails due to permissions)
  const addManualProject = (title, url) => {
    if (!title) return;

    // Generate a temporary ID based on the URL or title
    const projectId = url || `manual:${title.toLowerCase().replace(/\s+/g, '-')}`;

    const newProject = {
      id: projectId,
      title: title.trim(),
      url: url || null,
      manual: true,
    };

    // Add to metadata
    if (!repoMetadata.projects.find((p) => p.id === newProject.id)) {
      setRepoMetadata({
        ...repoMetadata,
        projects: [...repoMetadata.projects, newProject],
      });
    }

    // Save to settings for future use
    const existingSavedProjects = settings?.savedProjects || [];
    if (!existingSavedProjects.find((p) => p.id === newProject.id)) {
      hubspot.fetch(
        `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
        {
          method: 'PUT',
          body: {
            ...settings,
            savedProjects: [...existingSavedProjects, newProject],
          },
        }
      ).then((res) => {
        if (res.ok) {
          res.json().then((d) => setSettings(d.settings));
        }
      }).catch(() => {});
    }

    // Select the project
    setCreateProject(newProject.id);
    setShowManualProjectInput(false);
    setManualProjectTitle('');
    setShowProjectUrlInput(false);
    setProjectUrlInput('');
    setProjectLookupError(null);
  };

  // Fetch project fields (Status options, etc.) when a project is selected
  const fetchProjectFields = async (projectId) => {
    if (!projectId) {
      setProjectFields([]);
      setCreateStatus('');
      return;
    }

    setLoadingProjectFields(true);
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/repos/projects/fields?projectId=${encodeURIComponent(projectId)}&portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
        { method: 'GET' }
      );

      if (response.ok) {
        const data = await response.json();
        setProjectFields(data.fields || []);
      } else {
        console.error('Failed to fetch project fields');
        setProjectFields([]);
      }
    } catch (err) {
      console.error('Failed to fetch project fields:', err);
      setProjectFields([]);
    } finally {
      setLoadingProjectFields(false);
    }
  };

  // Handle project selection - fetch fields when project changes
  const handleProjectChange = (projectId) => {
    setCreateProject(projectId);
    setCreateStatus(''); // Reset status when project changes
    if (projectId) {
      fetchProjectFields(projectId);
    } else {
      setProjectFields([]);
    }
  };

  // Look up a project by its GitHub URL and save it for future use
  const lookupProjectByUrl = async (url) => {
    if (!url) return;

    setLookingUpProject(true);
    setProjectLookupError(null);

    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/repos/projects/lookup?url=${encodeURIComponent(url)}`,
        { method: 'GET' }
      );

      if (response.ok) {
        const data = await response.json();
        if (data.project) {
          // Add the project to our local list and select it
          const newProject = {
            id: data.project.id,
            title: data.project.title,
            number: data.project.number,
            url: data.project.url,
          };

          // Add to metadata if not already present
          if (!repoMetadata.projects.find((p) => p.id === newProject.id)) {
            setRepoMetadata({
              ...repoMetadata,
              projects: [...repoMetadata.projects, newProject],
            });
          }

          // Save to settings for future use (fire and forget)
          const existingSavedProjects = settings?.savedProjects || [];
          if (!existingSavedProjects.find((p) => p.id === newProject.id)) {
            hubspot.fetch(
              `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
              {
                method: 'PUT',
                body: {
                  ...settings,
                  savedProjects: [...existingSavedProjects, newProject],
                },
              }
            ).then((res) => {
              if (res.ok) {
                res.json().then((d) => setSettings(d.settings));
              }
            }).catch(() => {});
          }

          // Select the project
          setCreateProject(newProject.id);
          setShowProjectUrlInput(false);
          setProjectUrlInput('');
        }
      } else {
        const errorData = await response.json();
        setProjectLookupError(errorData.error || 'Project not found');
      }
    } catch (err) {
      setProjectLookupError(err.message);
    } finally {
      setLookingUpProject(false);
    }
  };

  const resetCreateForm = () => {
    setNewIssue({ repository: '', title: '', body: '' });
    setCreateLabels([]);
    setCreateAssignees([]);
    setCreateMilestone('');
    setCreateProject('');
    setProjectUrlInput('');
    setShowProjectUrlInput(false);
    setShowManualProjectInput(false);
    setManualProjectTitle('');
    setProjectLookupError(null);
    setSelectedTemplate('');
    setIncludeTicketHeader(true);
    setRepoMetadata({ labels: [], assignees: [], milestones: [], projects: [] });
    setGithubTemplates([]);
    setSelectedAttachments([]);
    setConversationMode('none');
    setProjectFields([]);
    setCreateStatus('');
  };

  const resetLinkForm = () => {
    setNewIssue({ repository: '', title: '', body: '' });
    setOpenIssues([]);
    setSelectedIssueId('');
    setSelectedLabels([]);
    setRepoMetadata({ labels: [], assignees: [], milestones: [], projects: [] });
    setSelectedAttachments([]);
  };

  const handleCreateIssue = async () => {
    if (!newIssue.repository || !newIssue.title) return;

    setCreating(true);
    try {
      // Build attachments data for selected files
      const attachmentsToInclude = selectedAttachments.length > 0
        ? ticketAttachments.filter((a) => selectedAttachments.includes(a.id))
        : [];

      // Find the Status field ID if status is selected
      const statusField = projectFields.find((f) => f.name === 'Status' && f.dataType === 'SINGLE_SELECT');

      // Include portalId and userId so backend can use user's GitHub token for project access
      const response = await hubspot.fetch(`${API_BASE_URL}/api/tickets/${ticketId}/issues?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`, {
        method: 'POST',
        body: {
          repository: newIssue.repository,
          title: newIssue.title,
          body: newIssue.body,
          labels: createLabels,
          assignees: createAssignees,
          milestone: createMilestone ? parseInt(createMilestone) : undefined,
          project: createProject || undefined,
          projectStatus: createStatus && statusField ? {
            fieldId: statusField.id,
            optionId: createStatus,
          } : undefined,
          includeTicketHeader,
          attachments: attachmentsToInclude,
          conversationMode,
        },
      });

      if (response.ok) {
        setShowCreateForm(false);
        resetCreateForm();
        onRefresh();
      }
    } catch (err) {
      console.error('Failed to create issue:', err);
    } finally {
      setCreating(false);
    }
  };

  const handleLinkIssue = async () => {
    if (!selectedIssueId || !newIssue.repository) return;

    const issue = openIssues.find((i) => String(i.id) === selectedIssueId);
    if (!issue) return;

    setLinking(true);
    try {
      // Build attachments data for selected files
      const attachmentsToInclude = selectedAttachments.length > 0
        ? ticketAttachments.filter((a) => selectedAttachments.includes(a.id))
        : [];

      await hubspot.fetch(`${API_BASE_URL}/api/tickets/${ticketId}/issues`, {
        method: 'PUT',
        body: {
          issueId: issue.id,
          issueNumber: issue.number,
          repository: newIssue.repository,
          labels: selectedLabels,
          attachments: attachmentsToInclude,
        },
      });
      setShowLinkForm(false);
      resetLinkForm();
      onRefresh();
    } catch (err) {
      console.error('Failed to link issue:', err);
    } finally {
      setLinking(false);
    }
  };

  const handleUnlink = async (issueId) => {
    setUnlinkingIssue(issueId);
    try {
      await hubspot.fetch(`${API_BASE_URL}/api/tickets/${ticketId}/issues/${issueId}`, {
        method: 'DELETE',
      });
      onRefresh();
    } catch (err) {
      console.error('Failed to unlink:', err);
    } finally {
      setUnlinkingIssue(null);
    }
  };

  const handleChangeIssueState = async (issueNumber, repository, currentState) => {
    const newState = currentState === 'open' ? 'closed' : 'open';
    setChangingStateFor(issueNumber);
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/tickets/${ticketId}/issues/${issueNumber}/state`,
        {
          method: 'PATCH',
          body: {
            state: newState,
            repository,
          },
        }
      );
      if (response.ok) {
        onRefresh();
      }
    } catch (err) {
      console.error('Failed to change issue state:', err);
    } finally {
      setChangingStateFor(null);
    }
  };

  const handlePostComment = async (issueNumber, repository) => {
    if (!commentContent.trim()) return;

    setPostingComment(true);
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/tickets/${ticketId}/issues/${issueNumber}/comments`,
        {
          method: 'POST',
          body: {
            content: commentContent,
            repository,
            createHubspotNote: true,
          },
        }
      );
      if (response.ok) {
        setCommentContent('');
        setCommentingOnIssue(null);
        onRefresh();
      }
    } catch (err) {
      console.error('Failed to post comment:', err);
    } finally {
      setPostingComment(false);
    }
  };

  if (showCreateForm) {
    const labelOptions = repoMetadata.labels.map((label) => ({
      label: label.name,
      value: label.name,
    }));

    const assigneeOptions = repoMetadata.assignees.map((assignee) => ({
      label: assignee.login,
      value: assignee.login,
    }));

    const milestoneOptions = repoMetadata.milestones.map((milestone) => ({
      label: milestone.title,
      value: String(milestone.number),
    }));

    // Combine repo projects with saved projects from settings (deduped)
    const allProjectsMap = new Map();
    // Add repo-discovered projects first
    repoMetadata.projects.forEach((p) => allProjectsMap.set(p.id, p));
    // Add saved projects (these persist across sessions)
    (settings?.savedProjects || []).forEach((p) => {
      if (!allProjectsMap.has(p.id)) {
        allProjectsMap.set(p.id, p);
      }
    });
    const allProjects = Array.from(allProjectsMap.values());

    const projectOptions = allProjects.map((project) => ({
      label: project.title,
      value: project.id,
    }));

    // Build template options with grouping by source
    const templateOptions = [];
    if (customTemplates.length > 0) {
      templateOptions.push({ label: '-- Custom Templates --', value: '', disabled: true });
      customTemplates.forEach((t) => {
        templateOptions.push({ label: t.name, value: t.id });
      });
    }
    if (githubTemplates.length > 0) {
      templateOptions.push({ label: '-- GitHub Templates --', value: '', disabled: true });
      githubTemplates.forEach((t) => {
        templateOptions.push({ label: t.name, value: `github:${t.path}` });
      });
    }

    return (
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Create GitHub Issue</Text>

        {/* Project Section - at the top */}
        <Flex direction="column" gap="xs">
          {projectOptions.length > 0 && !showProjectUrlInput && (
            <Select
              label="Project"
              name="project"
              value={createProject}
              onChange={handleProjectChange}
              options={projectOptions}
              placeholder="No project"
            />
          )}

          {/* Status dropdown - shows when project is selected and has Status field */}
          {createProject && loadingProjectFields && (
            <Flex direction="row" align="center" gap="xs">
              <LoadingSpinner size="xs" />
              <Text variant="microcopy">Loading project fields...</Text>
            </Flex>
          )}
          {createProject && !loadingProjectFields && projectFields.length > 0 && (() => {
            const statusField = projectFields.find((f) => f.name === 'Status' && f.dataType === 'SINGLE_SELECT');
            if (!statusField || !statusField.options) return null;
            const statusOptions = statusField.options.map((opt) => ({
              label: opt.name,
              value: opt.id,
            }));
            return (
              <Select
                label="Status"
                name="status"
                value={createStatus}
                onChange={setCreateStatus}
                options={statusOptions}
                placeholder="No status (default)"
              />
            );
          })()}

          {showProjectUrlInput && !showManualProjectInput ? (
                  <Flex direction="column" gap="xs">
                    <Input
                      label="Project URL"
                      name="projectUrl"
                      value={projectUrlInput}
                      onChange={setProjectUrlInput}
                      placeholder="https://github.com/users/owner/projects/1"
                    />
                    {projectLookupError && (
                      <Flex direction="column" gap="xs">
                        <Alert title="Project not found" variant="warning">
                          <Text variant="microcopy">
                            {projectLookupError}
                          </Text>
                          <Text variant="microcopy">
                            Tip: Link the project to a repository in GitHub (Project Settings &gt; Link a repository), then try again. Or use "Add Manually" below.
                          </Text>
                        </Alert>
                      </Flex>
                    )}
                    <Flex direction="row" gap="xs" wrap="wrap">
                      <Button
                        variant="primary"
                        size="xs"
                        onClick={() => lookupProjectByUrl(projectUrlInput)}
                        disabled={lookingUpProject || !projectUrlInput}
                      >
                        {lookingUpProject ? 'Looking up...' : 'Lookup'}
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => setShowManualProjectInput(true)}
                      >
                        Add Manually
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          setShowProjectUrlInput(false);
                          setProjectUrlInput('');
                          setProjectLookupError(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </Flex>
                  </Flex>
                ) : showManualProjectInput ? (
                  <Flex direction="column" gap="xs">
                    <Text variant="microcopy">
                      Add project manually (for private projects the app cannot access):
                    </Text>
                    <Input
                      label="Project Name"
                      name="manualProjectTitle"
                      value={manualProjectTitle}
                      onChange={setManualProjectTitle}
                      placeholder="e.g., My Project Board"
                    />
                    <Flex direction="row" gap="xs">
                      <Button
                        variant="primary"
                        size="xs"
                        onClick={() => addManualProject(manualProjectTitle, projectUrlInput)}
                        disabled={!manualProjectTitle}
                      >
                        Add Project
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          setShowManualProjectInput(false);
                          setManualProjectTitle('');
                          setShowProjectUrlInput(false);
                          setProjectUrlInput('');
                          setProjectLookupError(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </Flex>
                  </Flex>
                ) : (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setShowProjectUrlInput(true)}
                  >
                    Add project
                  </Button>
                )}

          {!showProjectUrlInput && projectOptions.length === 0 && (
            <Text variant="microcopy">
              No projects found. For user-owned projects, link the project to a repository in GitHub first (Project Settings &gt; Link a repository), then use "Add project" to add it here.
            </Text>
          )}
        </Flex>

        <Select
          label="Repository"
          name="repository"
          value={newIssue.repository}
          onChange={handleCreateRepoChange}
          options={repositories.map((r) => ({ label: r.full_name, value: r.full_name }))}
          placeholder="Select a repository"
        />

        {allTemplates.length > 0 && (
          <Select
            label="Template"
            name="template"
            value={selectedTemplate}
            onChange={applyTemplate}
            options={templateOptions}
            placeholder="Select a template (optional)"
          />
        )}

        <Input
          label="Title"
          name="title"
          value={newIssue.title}
          onChange={(value) => setNewIssue({ ...newIssue, title: value })}
        />
        <TextArea
          label="Description"
          name="body"
          value={newIssue.body}
          onChange={(value) => setNewIssue({ ...newIssue, body: value })}
        />

        {newIssue.repository && (
          loadingMetadata ? (
            <Flex direction="row" align="center" gap="xs">
              <LoadingSpinner size="xs" />
              <Text variant="microcopy">Loading repository options...</Text>
            </Flex>
          ) : (
            <>
              {labelOptions.length > 0 && (
                <MultiSelect
                  label="Labels"
                  name="labels"
                  value={createLabels}
                  onChange={setCreateLabels}
                  options={labelOptions}
                  placeholder="Select labels"
                />
              )}
              {assigneeOptions.length > 0 && (
                <MultiSelect
                  label="Assignees"
                  name="assignees"
                  value={createAssignees}
                  onChange={setCreateAssignees}
                  options={assigneeOptions}
                  placeholder="Select assignees"
                />
              )}
              {milestoneOptions.length > 0 && (
                <Select
                  label="Milestone"
                  name="milestone"
                  value={createMilestone}
                  onChange={setCreateMilestone}
                  options={milestoneOptions}
                  placeholder="No milestone"
                />
              )}
            </>
          )
        )}

        <Checkbox
          checked={includeTicketHeader}
          onChange={setIncludeTicketHeader}
        >
          Include HubSpot Ticket Header
        </Checkbox>

        {/* Conversation Content Section */}
        <Flex direction="column" gap="xs">
          <Text format={{ fontWeight: 'bold' }}>Include Conversation</Text>
          <Flex direction="row" gap="xs">
            <Button
              variant={conversationMode === 'none' ? 'primary' : 'secondary'}
              size="xs"
              onClick={() => setConversationMode('none')}
            >
              None
            </Button>
            <Button
              variant={conversationMode === 'op' ? 'primary' : 'secondary'}
              size="xs"
              onClick={() => setConversationMode('op')}
            >
              OP
            </Button>
            <Button
              variant={conversationMode === 'latest' ? 'primary' : 'secondary'}
              size="xs"
              onClick={() => setConversationMode('latest')}
            >
              Latest
            </Button>
            <Button
              variant={conversationMode === 'all' ? 'primary' : 'secondary'}
              size="xs"
              onClick={() => setConversationMode('all')}
            >
              All
            </Button>
          </Flex>
          <Text variant="microcopy">
            {conversationMode === 'none' && 'No ticket content will be included'}
            {conversationMode === 'op' && 'Original ticket content will be included'}
            {conversationMode === 'latest' && 'Latest comment will be included'}
            {conversationMode === 'all' && 'All conversation history will be included'}
          </Text>
        </Flex>

        {/* Attachments Section */}
        {loadingAttachments ? (
          <Flex direction="row" align="center" gap="xs">
            <LoadingSpinner size="xs" />
            <Text variant="microcopy">Loading attachments...</Text>
          </Flex>
        ) : ticketAttachments.length > 0 && (
          <Flex direction="column" gap="xs">
            <Flex direction="row" align="center" justify="between">
              <Text format={{ fontWeight: 'bold' }}>Attachments</Text>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  const allSelected = ticketAttachments.every((a) => selectedAttachments.includes(a.id));
                  if (allSelected) {
                    setSelectedAttachments([]);
                  } else {
                    setSelectedAttachments(ticketAttachments.map((a) => a.id));
                  }
                }}
              >
                {ticketAttachments.every((a) => selectedAttachments.includes(a.id)) ? 'Deselect All' : 'Select All'}
              </Button>
            </Flex>
            <Text variant="microcopy">Select files to include as links in the issue body</Text>
            {ticketAttachments.map((attachment) => (
              <Checkbox
                key={attachment.id}
                checked={selectedAttachments.includes(attachment.id)}
                onChange={(checked) => {
                  if (checked) {
                    setSelectedAttachments([...selectedAttachments, attachment.id]);
                  } else {
                    setSelectedAttachments(selectedAttachments.filter((id) => id !== attachment.id));
                  }
                }}
              >
                {attachment.name} ({formatFileSize(attachment.size)})
              </Checkbox>
            ))}
          </Flex>
        )}

        <Flex direction="row" gap="xs">
          <LoadingButton
            variant="primary"
            size="sm"
            loading={creating}
            onClick={handleCreateIssue}
            disabled={!newIssue.repository || !newIssue.title}
          >
            Create
          </LoadingButton>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setShowCreateForm(false);
              resetCreateForm();
            }}
            disabled={creating}
          >
            Cancel
          </Button>
        </Flex>
      </Flex>
    );
  }

  if (showLinkForm) {
    const issueOptions = openIssues.map((issue) => ({
      label: `#${issue.number}: ${issue.title}`,
      value: String(issue.id),
    }));

    const labelOptions = repoMetadata.labels.map((label) => ({
      label: label.name,
      value: label.name,
    }));

    return (
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Link Existing Issue</Text>
        <Select
          label="Repository"
          name="repository"
          value={newIssue.repository}
          onChange={handleLinkRepoChange}
          options={repositories.map((r) => ({ label: r.full_name, value: r.full_name }))}
          placeholder="Select a repository"
        />

        {newIssue.repository && (
          loadingIssues ? (
            <Flex direction="row" align="center" gap="xs">
              <LoadingSpinner size="xs" />
              <Text variant="microcopy">Loading issues and labels...</Text>
            </Flex>
          ) : openIssues.length > 0 ? (
            <>
              <Select
                label="Open Issue"
                name="issue"
                value={selectedIssueId}
                onChange={setSelectedIssueId}
                options={issueOptions}
                placeholder="Select an issue to link"
              />
              {repoMetadata.labels.length > 0 && (
                <MultiSelect
                  label="Add Labels (optional)"
                  name="labels"
                  value={selectedLabels}
                  onChange={setSelectedLabels}
                  options={labelOptions}
                  placeholder="Select labels to add"
                />
              )}
            </>
          ) : (
            <Text variant="microcopy">No open issues found in this repository</Text>
          )
        )}

        {/* Attachments Section */}
        {loadingAttachments ? (
          <Flex direction="row" align="center" gap="xs">
            <LoadingSpinner size="xs" />
            <Text variant="microcopy">Loading attachments...</Text>
          </Flex>
        ) : ticketAttachments.length > 0 && (
          <Flex direction="column" gap="xs">
            <Flex direction="row" align="center" justify="between">
              <Text format={{ fontWeight: 'bold' }}>Attachments</Text>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  const allSelected = ticketAttachments.every((a) => selectedAttachments.includes(a.id));
                  if (allSelected) {
                    setSelectedAttachments([]);
                  } else {
                    setSelectedAttachments(ticketAttachments.map((a) => a.id));
                  }
                }}
              >
                {ticketAttachments.every((a) => selectedAttachments.includes(a.id)) ? 'Deselect All' : 'Select All'}
              </Button>
            </Flex>
            <Text variant="microcopy">Select files to add as a comment on the issue</Text>
            {ticketAttachments.map((attachment) => (
              <Checkbox
                key={attachment.id}
                checked={selectedAttachments.includes(attachment.id)}
                onChange={(checked) => {
                  if (checked) {
                    setSelectedAttachments([...selectedAttachments, attachment.id]);
                  } else {
                    setSelectedAttachments(selectedAttachments.filter((id) => id !== attachment.id));
                  }
                }}
              >
                {attachment.name} ({formatFileSize(attachment.size)})
              </Checkbox>
            ))}
          </Flex>
        )}

        <Flex direction="row" gap="xs">
          <LoadingButton
            variant="primary"
            size="sm"
            loading={linking}
            onClick={handleLinkIssue}
            disabled={!selectedIssueId}
          >
            Link Issue
          </LoadingButton>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              setShowLinkForm(false);
              resetLinkForm();
            }}
            disabled={linking}
          >
            Cancel
          </Button>
        </Flex>
      </Flex>
    );
  }

  return (
    <Flex direction="column" gap="sm">
      <Flex direction="row" gap="xs">
        <Button variant="primary" size="sm" onClick={() => setShowCreateForm(true)}>
          Create Issue
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setShowLinkForm(true)}>
          Link Existing
        </Button>
      </Flex>

      {issues.length === 0 ? (
        <EmptyState title="No linked issues" layout="vertical">
          <Text>Create or link a GitHub issue to get started.</Text>
        </EmptyState>
      ) : (
        <Flex direction="column" gap="xs">
          {issues.map((issue) => (
            <Tile key={issue.id} compact={true}>
              <Flex direction="column" gap="xs">
                <Flex direction="row" justify="end">
                  <Tag variant={issue.state === 'open' ? 'success' : 'default'}>
                    {issue.state === 'open' ? 'Open' : 'Closed'}
                  </Tag>
                </Flex>
                <Flex direction="row">
                  <Link href={{ url: issue.html_url, external: true }}>
                    #{issue.number}: {issue.title}
                  </Link>
                </Flex>
                <Flex direction="row" gap="xs">
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => {
                      if (commentingOnIssue === issue.number) {
                        setCommentingOnIssue(null);
                        setCommentContent('');
                      } else {
                        setCommentingOnIssue(issue.number);
                        setCommentContent('');
                      }
                    }}
                  >
                    {commentingOnIssue === issue.number ? 'Cancel' : 'Comment'}
                  </Button>
                  <LoadingButton
                    variant={issue.state === 'open' ? 'secondary' : 'primary'}
                    size="xs"
                    loading={changingStateFor === issue.number}
                    onClick={() => handleChangeIssueState(issue.number, issue.repository, issue.state)}
                  >
                    {issue.state === 'open' ? 'Close' : 'Reopen'}
                  </LoadingButton>
                  <LoadingButton
                    variant="destructive"
                    size="xs"
                    loading={unlinkingIssue === issue.id}
                    onClick={() => handleUnlink(issue.id)}
                  >
                    Unlink
                  </LoadingButton>
                </Flex>
                {commentingOnIssue === issue.number && (
                  <Flex direction="column" gap="xs">
                    <TextArea
                      label="Comment"
                      name={`comment-${issue.number}`}
                      value={commentContent}
                      onChange={setCommentContent}
                      onInput={setCommentContent}
                      placeholder="Write a comment to post on this GitHub issue..."
                    />
                    <Flex direction="row" gap="xs">
                      <LoadingButton
                        variant="primary"
                        size="xs"
                        loading={postingComment}
                        onClick={() => handlePostComment(issue.number, issue.repository)}
                        disabled={!commentContent.trim()}
                      >
                        Post to GitHub
                      </LoadingButton>
                    </Flex>
                  </Flex>
                )}
              </Flex>
            </Tile>
          ))}
        </Flex>
      )}
    </Flex>
  );
}

export default GitHubCard;
