import { useState, useEffect } from 'react';
import {
  hubspot,
  Flex,
  Text,
  Button,
  Input,
  TextArea,
  Select,
  Alert,
  LoadingSpinner,
  EmptyState,
  Divider,
  Tag,
  Accordion,
  Link,
} from '@hubspot/ui-extensions';

// Set this to your deployed Cloud Functions URL before uploading to HubSpot.
// Format: https://us-central1-YOUR_GCP_PROJECT_ID.cloudfunctions.net/git-spot-api
const API_BASE_URL = 'https://us-central1-YOUR_GCP_PROJECT_ID.cloudfunctions.net/git-spot-api';

hubspot.extend(({ context }) => <TemplateSettings context={context} />);

function TemplateSettings({ context }) {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);

  // Settings state
  const [settings, setSettings] = useState({});
  const [repositories, setRepositories] = useState([]);
  const [availableProjects, setAvailableProjects] = useState([]);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMessage, setSettingsMessage] = useState(null);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [savingNotification, setSavingNotification] = useState(false);
  const [notificationMessage, setNotificationMessage] = useState(null);

  // Admin setup state
  const [initializingEvents, setInitializingEvents] = useState(false);
  const [eventsMessage, setEventsMessage] = useState(null);

  // GitHub connection state
  const [githubStatus, setGithubStatus] = useState({ connected: false, loading: true });
  const [connectingGithub, setConnectingGithub] = useState(false);
  const [oauthUrl, setOauthUrl] = useState(null);
  const [oauthError, setOauthError] = useState(null);

  const portalId = context?.portal?.id || 'default';
  const userId = context?.user?.id || 'default';

  useEffect(() => {
    fetchAll();
  }, []);

  // Poll for connection status when connecting
  useEffect(() => {
    if (!connectingGithub) return;

    // Poll every 2 seconds to check if user completed OAuth
    const interval = setInterval(async () => {
      await fetchGitHubStatus();
    }, 2000);

    // Stop polling after 5 minutes
    const timeout = setTimeout(() => {
      setConnectingGithub(false);
    }, 5 * 60 * 1000);

    return () => {
      clearInterval(interval);
      clearTimeout(timeout);
    };
  }, [connectingGithub]);

  const fetchAll = async () => {
    setLoading(true);
    await Promise.all([fetchTemplates(), fetchSettings(), fetchRepositories(), fetchGitHubStatus(), fetchProjects()]);
    setLoading(false);
  };

  const fetchGitHubStatus = async () => {
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/github/status?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
        { method: 'GET' }
      );
      if (response.ok) {
        const data = await response.json();
        setGithubStatus({ ...data, loading: false });
        // If connected, stop the connecting flow
        if (data.connected && connectingGithub) {
          setConnectingGithub(false);
          setOauthUrl(null);
        }
      } else {
        setGithubStatus({ connected: false, loading: false });
      }
    } catch (err) {
      console.error('Failed to fetch GitHub status:', err);
      setGithubStatus({ connected: false, loading: false });
    }
  };

  const handleConnectGitHub = async () => {
    setConnectingGithub(true);
    setOauthUrl(null);
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/github/authorize?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
        { method: 'GET' }
      );
      if (response.ok) {
        const data = await response.json();
        // Set the URL for the user to click (can't use window.open in HubSpot sandbox)
        setOauthUrl(data.url);
      } else {
        const errData = await response.json();
        console.error('Failed to get OAuth URL:', errData);
        setConnectingGithub(false);
      }
    } catch (err) {
      console.error('Failed to connect GitHub:', err);
      setConnectingGithub(false);
    }
  };

  const handleCancelConnect = () => {
    setConnectingGithub(false);
    setOauthUrl(null);
  };

  const handleDisconnectGitHub = async () => {
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/github/disconnect?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
        { method: 'DELETE' }
      );
      if (response.ok) {
        setGithubStatus({ connected: false, loading: false });
      }
    } catch (err) {
      console.error('Failed to disconnect GitHub:', err);
    }
  };

  const fetchSettings = async () => {
    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
        { method: 'GET' }
      );
      if (response.ok) {
        const data = await response.json();
        setSettings(data.settings || {});
      }
    } catch (err) {
      console.error('Failed to fetch settings:', err);
    }
  };

  const fetchRepositories = async () => {
    try {
      // We need to get repos from the GitHub data endpoint
      // Using a dummy ticket ID just to get the repositories list
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/repos`,
        { method: 'GET' }
      );
      if (response.ok) {
        const data = await response.json();
        setRepositories(data.repositories || []);
      }
    } catch (err) {
      console.error('Failed to fetch repositories:', err);
    }
  };

  const fetchProjects = async () => {
    // First check if we have a default repository to fetch projects for
    // Otherwise use the first available repo, or fetch from user's connected account
    setLoadingProjects(true);
    try {
      // Get projects from the default repo's metadata (if we have one)
      const currentSettings = settings.defaultRepository || null;
      if (currentSettings) {
        const [owner, repo] = currentSettings.split('/');
        const response = await hubspot.fetch(
          `${API_BASE_URL}/api/repos/${owner}/${repo}/metadata?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
          { method: 'GET' }
        );
        if (response.ok) {
          const data = await response.json();
          setAvailableProjects(data.projects || []);
        }
      }
    } catch (err) {
      console.error('Failed to fetch projects:', err);
    } finally {
      setLoadingProjects(false);
    }
  };

  // Refetch projects when default repository changes
  useEffect(() => {
    if (settings.defaultRepository) {
      fetchProjects();
    }
  }, [settings.defaultRepository]);

  const handleSaveDefaultRepo = async (repoFullName) => {
    setSavingSettings(true);
    setSettingsMessage(null);

    try {
      // If changing repo, also fetch and cache the metadata for that repo
      let metadataToCache = settings.cachedRepoMetadata || {};

      if (repoFullName) {
        const [owner, repo] = repoFullName.split('/');
        const metaResponse = await hubspot.fetch(
          `${API_BASE_URL}/api/repos/${owner}/${repo}/metadata?portalId=${encodeURIComponent(portalId)}&userId=${encodeURIComponent(userId)}`,
          { method: 'GET' }
        );
        if (metaResponse.ok) {
          const metaData = await metaResponse.json();
          metadataToCache = {
            repository: repoFullName,
            labels: metaData.labels || [],
            assignees: metaData.assignees || [],
            milestones: metaData.milestones || [],
            projects: metaData.projects || [],
          };
          // Also update available projects for the dropdown
          setAvailableProjects(metaData.projects || []);
        }
      }

      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
        {
          method: 'PUT',
          body: {
            ...settings,
            defaultRepository: repoFullName || null,
            cachedRepoMetadata: metadataToCache,
          },
        }
      );

      if (response.ok) {
        const data = await response.json();
        setSettings(data.settings || {});
        setSettingsMessage({ type: 'success', text: 'Default repository saved!' });
        // Clear message after 3 seconds
        setTimeout(() => setSettingsMessage(null), 3000);
      } else {
        setSettingsMessage({ type: 'error', text: 'Failed to save settings' });
      }
    } catch (err) {
      setSettingsMessage({ type: 'error', text: err.message });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveDefaultProject = async (projectId) => {
    setSavingSettings(true);
    setSettingsMessage(null);

    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
        {
          method: 'PUT',
          body: {
            ...settings,
            defaultProject: projectId || null,
          },
        }
      );

      if (response.ok) {
        const data = await response.json();
        setSettings(data.settings || {});
        setSettingsMessage({ type: 'success', text: 'Default project saved!' });
        setTimeout(() => setSettingsMessage(null), 3000);
      } else {
        setSettingsMessage({ type: 'error', text: 'Failed to save settings' });
      }
    } catch (err) {
      setSettingsMessage({ type: 'error', text: err.message });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleRemoveSavedProject = async (projectId) => {
    const updatedProjects = (settings.savedProjects || []).filter((p) => p.id !== projectId);

    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
        {
          method: 'PUT',
          body: {
            ...settings,
            savedProjects: updatedProjects,
          },
        }
      );

      if (response.ok) {
        const data = await response.json();
        setSettings(data.settings || {});
      }
    } catch (err) {
      console.error('Failed to remove saved project:', err);
    }
  };

  const handleSaveNotificationMode = async (mode) => {
    setSavingNotification(true);
    setNotificationMessage(null);

    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/settings?portalId=${encodeURIComponent(portalId)}`,
        {
          method: 'PUT',
          body: {
            ...settings,
            notificationMode: mode,
          },
        }
      );

      if (response.ok) {
        const data = await response.json();
        setSettings(data.settings || {});
        setNotificationMessage({ type: 'success', text: 'Notification preferences saved!' });
        setTimeout(() => setNotificationMessage(null), 3000);
      } else {
        setNotificationMessage({ type: 'error', text: 'Failed to save settings' });
      }
    } catch (err) {
      setNotificationMessage({ type: 'error', text: err.message });
    } finally {
      setSavingNotification(false);
    }
  };

  const handleInitializeEvents = async () => {
    setInitializingEvents(true);
    setEventsMessage(null);

    try {
      const response = await hubspot.fetch(
        `${API_BASE_URL}/api/auth/events/initialize?portalId=${encodeURIComponent(portalId)}`,
        { method: 'POST' }
      );

      if (response.ok) {
        const data = await response.json();
        setEventsMessage({
          type: 'success',
          text: `Custom events initialized! Created: ${data.results?.created?.length || 0}, Existing: ${data.results?.existing?.length || 0}`,
        });
      } else {
        const errData = await response.json();
        setEventsMessage({ type: 'error', text: errData.error || 'Failed to initialize events' });
      }
    } catch (err) {
      setEventsMessage({ type: 'error', text: err.message });
    } finally {
      setInitializingEvents(false);
    }
  };

  const fetchTemplates = async () => {
    setError(null);

    try {
      // Use query parameter instead of header (hubspot.fetch doesn't support custom headers)
      const response = await hubspot.fetch(`${API_BASE_URL}/api/templates?portalId=${encodeURIComponent(portalId)}`, {
        method: 'GET',
      });

      if (!response.ok) {
        throw new Error('Failed to fetch templates');
      }

      const data = await response.json();
      setTemplates(data.templates || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteTemplate = async (templateId) => {
    try {
      const response = await hubspot.fetch(`${API_BASE_URL}/api/templates/${templateId}?portalId=${encodeURIComponent(portalId)}`, {
        method: 'DELETE',
      });

      if (response.ok) {
        fetchTemplates();
      }
    } catch (err) {
      console.error('Failed to delete template:', err);
    }
  };

  if (loading) {
    return (
      <Flex direction="column" align="center" justify="center" gap="md">
        <LoadingSpinner size="md" />
        <Text>Loading templates...</Text>
      </Flex>
    );
  }

  if (error) {
    return (
      <Alert title="Error" variant="error">
        <Text>{error}</Text>
        <Button variant="secondary" size="sm" onClick={fetchTemplates}>
          Retry
        </Button>
      </Alert>
    );
  }

  return (
    <Flex direction="column" gap="lg">
      {/* GitHub Connection Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>GitHub Account</Text>
        <Text variant="microcopy">
          Connect your GitHub account to access all your projects, including private user-owned projects.
        </Text>

        {githubStatus.loading ? (
          <Flex direction="row" align="center" gap="xs">
            <LoadingSpinner size="xs" />
            <Text variant="microcopy">Checking connection...</Text>
          </Flex>
        ) : githubStatus.connected ? (
          <Flex direction="column" gap="xs">
            <Flex direction="row" align="center" gap="sm">
              <Tag variant="success">Connected</Tag>
              <Text>as <Text format={{ fontWeight: 'bold' }}>{githubStatus.githubLogin}</Text></Text>
            </Flex>
            {githubStatus.isShared && (
              <Text variant="microcopy">Using shared connection from another team member</Text>
            )}
            <Button variant="secondary" size="xs" onClick={handleDisconnectGitHub}>
              Disconnect
            </Button>
          </Flex>
        ) : connectingGithub && oauthUrl ? (
          <Flex direction="column" gap="xs">
            <Text variant="microcopy">
              Click the link below to authorize GitSpot with GitHub. This page will update automatically once connected.
            </Text>
            <Link href={oauthUrl} external={true}>
              Authorize with GitHub
            </Link>
            <Flex direction="row" align="center" gap="xs">
              <LoadingSpinner size="xs" />
              <Text variant="microcopy">Waiting for authorization...</Text>
            </Flex>
            <Button variant="secondary" size="xs" onClick={handleCancelConnect}>
              Cancel
            </Button>
          </Flex>
        ) : (
          <Flex direction="column" gap="xs">
            <Text variant="microcopy">
              Not connected. Connect your GitHub to access your personal projects.
            </Text>
            <Button
              variant="primary"
              size="sm"
              onClick={handleConnectGitHub}
              disabled={connectingGithub}
            >
              {connectingGithub ? 'Getting authorization link...' : 'Connect GitHub Account'}
            </Button>
          </Flex>
        )}
      </Flex>

      <Divider />

      {/* Notification Preferences Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Notification Preferences</Text>
        <Text variant="microcopy">
          Choose how GitHub activity is recorded on tickets. Notes appear in the ticket timeline,
          custom events can be used for reporting and automation.
        </Text>

        <Select
          label="Notification Mode"
          name="notificationMode"
          value={settings.notificationMode || 'both'}
          onChange={(value) => handleSaveNotificationMode(value)}
          options={[
            { label: 'Both Notes & Events (Recommended)', value: 'both' },
            { label: 'Notes Only', value: 'notes' },
            { label: 'Custom Events Only', value: 'events' },
            { label: 'None (Disable notifications)', value: 'none' },
          ]}
        />
        {savingNotification && (
          <Flex direction="row" align="center" gap="xs">
            <LoadingSpinner size="xs" />
            <Text variant="microcopy">Saving...</Text>
          </Flex>
        )}
        {notificationMessage && (
          <Text variant="microcopy" format={{ fontWeight: notificationMessage.type === 'error' ? 'bold' : 'regular' }}>
            {notificationMessage.text}
          </Text>
        )}
      </Flex>

      <Divider />

      {/* Custom Events Setup Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Custom Events Setup</Text>
        <Text variant="microcopy">
          Initialize HubSpot custom event definitions for GitHub activity tracking.
          This creates the event schemas used for reporting and automation. Only needs to be run once,
          but can be re-run safely if events are missing.
        </Text>

        <Flex direction="row" align="center" gap="sm">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleInitializeEvents}
            disabled={initializingEvents}
          >
            {initializingEvents ? 'Initializing...' : 'Initialize Custom Events'}
          </Button>
          {initializingEvents && <LoadingSpinner size="xs" />}
        </Flex>

        {eventsMessage && (
          <Alert
            title={eventsMessage.type === 'success' ? 'Success' : 'Error'}
            variant={eventsMessage.type === 'success' ? 'success' : 'error'}
          >
            <Text>{eventsMessage.text}</Text>
          </Alert>
        )}
      </Flex>

      <Divider />

      {/* Default Repository Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Default Repository</Text>
        <Text variant="microcopy">
          Set a default repository to speed up issue creation. This will be pre-selected when creating issues.
        </Text>

        {repositories.length > 0 ? (
          <Flex direction="column" gap="xs">
            <Select
              label="Default Repository"
              name="defaultRepository"
              value={settings.defaultRepository || ''}
              onChange={handleSaveDefaultRepo}
              options={[
                { label: 'None (select each time)', value: '' },
                ...repositories.map((r) => ({ label: r.full_name, value: r.full_name })),
              ]}
              placeholder="Select a default repository"
            />
            {savingSettings && (
              <Flex direction="row" align="center" gap="xs">
                <LoadingSpinner size="xs" />
                <Text variant="microcopy">Saving...</Text>
              </Flex>
            )}
            {settingsMessage && (
              <Text variant="microcopy" format={{ fontWeight: settingsMessage.type === 'error' ? 'bold' : 'regular' }}>
                {settingsMessage.text}
              </Text>
            )}
            {settings.cachedRepoMetadata && (
              <Text variant="microcopy">
                Cached: {settings.cachedRepoMetadata.labels?.length || 0} labels, {settings.cachedRepoMetadata.assignees?.length || 0} assignees, {settings.cachedRepoMetadata.projects?.length || 0} projects, {settings.cachedRepositories?.length || 0} repos
              </Text>
            )}
          </Flex>
        ) : (
          <Text variant="microcopy">No repositories available. Make sure the GitHub App is installed.</Text>
        )}
      </Flex>

      <Divider />

      {/* Default Project Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Default Project</Text>
        <Text variant="microcopy">
          Set a default GitHub Project to automatically assign issues to. This saves time when you primarily use one project.
        </Text>

        {loadingProjects ? (
          <Flex direction="row" align="center" gap="xs">
            <LoadingSpinner size="xs" />
            <Text variant="microcopy">Loading projects...</Text>
          </Flex>
        ) : (
          <Flex direction="column" gap="xs">
            {(() => {
              // Combine available projects with saved projects (deduped)
              const allProjectsMap = new Map();
              availableProjects.forEach((p) => allProjectsMap.set(p.id, p));
              (settings.savedProjects || []).forEach((p) => {
                if (!allProjectsMap.has(p.id)) allProjectsMap.set(p.id, p);
              });
              // Also include cached projects
              (settings.cachedRepoMetadata?.projects || []).forEach((p) => {
                if (!allProjectsMap.has(p.id)) allProjectsMap.set(p.id, p);
              });
              const allProjects = Array.from(allProjectsMap.values());

              if (allProjects.length === 0) {
                return (
                  <Text variant="microcopy">
                    No projects available. Set a default repository first, or connect your GitHub account to access your projects.
                  </Text>
                );
              }

              return (
                <Select
                  label="Default Project"
                  name="defaultProject"
                  value={settings.defaultProject || ''}
                  onChange={handleSaveDefaultProject}
                  options={[
                    { label: 'None (select each time)', value: '' },
                    ...allProjects.map((p) => ({ label: p.title, value: p.id })),
                  ]}
                  placeholder="Select a default project"
                />
              );
            })()}
          </Flex>
        )}
      </Flex>

      <Divider />

      {/* Saved Projects Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Saved Projects</Text>
        <Text variant="microcopy">
          Projects that have been manually added. These will appear in the project dropdown when creating issues.
        </Text>

        {settings.savedProjects && settings.savedProjects.length > 0 ? (
          <Flex direction="column" gap="xs">
            {settings.savedProjects.map((project, idx) => (
              <Flex key={project.id || idx} direction="row" justify="between" align="center" gap="sm">
                <Flex direction="column" gap="flush">
                  <Text>{project.title}</Text>
                  {project.url && (
                    <Text variant="microcopy">{project.url}</Text>
                  )}
                </Flex>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => handleRemoveSavedProject(project.id)}
                >
                  Remove
                </Button>
              </Flex>
            ))}
          </Flex>
        ) : (
          <Text variant="microcopy">No saved projects. Projects added manually from the issue creation form will appear here.</Text>
        )}
      </Flex>

      <Divider />

      {/* Issue Templates Section */}
      <Flex direction="column" gap="sm">
        <Text format={{ fontWeight: 'bold' }}>Issue Templates</Text>
        <Text variant="microcopy">
          Create reusable templates for GitHub issues. Use placeholders like {'{{ticket.subject}}'} to dynamically insert ticket data.
        </Text>
      </Flex>

      <Divider />

      {showCreateForm || editingTemplate ? (
        <TemplateForm
          template={editingTemplate}
          portalId={portalId}
          onSave={() => {
            setShowCreateForm(false);
            setEditingTemplate(null);
            fetchTemplates();
          }}
          onCancel={() => {
            setShowCreateForm(false);
            setEditingTemplate(null);
          }}
        />
      ) : (
        <>
          <Button variant="primary" size="sm" onClick={() => setShowCreateForm(true)}>
            Create Template
          </Button>

          {templates.length === 0 ? (
            <EmptyState
              title="No templates yet"
              layout="vertical"
            >
              <Text>Create your first issue template to speed up issue creation.</Text>
            </EmptyState>
          ) : (
            <Flex direction="column" gap="sm">
              {templates.map((template) => (
                <TemplateCard
                  key={template.id}
                  template={template}
                  onEdit={() => setEditingTemplate(template)}
                  onDelete={() => handleDeleteTemplate(template.id)}
                />
              ))}
            </Flex>
          )}
        </>
      )}

      <Divider />

      <Accordion title="Available Placeholders" defaultOpen={false}>
        <Flex direction="column" gap="xs">
          <Text variant="microcopy">{'{{ticket.id}}'} - Ticket ID</Text>
          <Text variant="microcopy">{'{{ticket.subject}}'} - Ticket subject/title</Text>
          <Text variant="microcopy">{'{{ticket.content}}'} - Ticket description</Text>
          <Text variant="microcopy">{'{{ticket.priority}}'} - Ticket priority</Text>
          <Text variant="microcopy">{'{{ticket.status}}'} - Pipeline stage</Text>
          <Text variant="microcopy">{'{{ticket.contact_email}}'} - Contact email</Text>
          <Text variant="microcopy">{'{{ticket.contact_name}}'} - Contact name</Text>
          <Text variant="microcopy">{'{{ticket.company_name}}'} - Company name</Text>
          <Text variant="microcopy">{'{{ticket.created_date}}'} - Creation date</Text>
          <Text variant="microcopy">{'{{ticket.url}}'} - HubSpot ticket URL</Text>
        </Flex>
      </Accordion>
    </Flex>
  );
}

function TemplateCard({ template, onEdit, onDelete }) {
  const [confirmDelete, setConfirmDelete] = useState(false);

  return (
    <Flex direction="column" gap="sm">
      <Divider />
      <Flex direction="row" justify="between" align="center">
        <Text format={{ fontWeight: 'bold' }}>{template.name}</Text>
        <Flex direction="row" gap="xs">
          <Button variant="secondary" size="xs" onClick={onEdit}>
            Edit
          </Button>
          {confirmDelete ? (
            <>
              <Button variant="destructive" size="xs" onClick={onDelete}>
                Confirm
              </Button>
              <Button variant="secondary" size="xs" onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button variant="secondary" size="xs" onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
        </Flex>
      </Flex>

      {template.title && (
        <Text variant="microcopy">
          <Text format={{ fontWeight: 'bold' }}>Title: </Text>
          {template.title}
        </Text>
      )}

      {template.labels && template.labels.length > 0 && (
        <Flex direction="row" gap="xs" wrap="wrap">
          {template.labels.map((label, idx) => (
            <Tag key={idx}>{label}</Tag>
          ))}
        </Flex>
      )}

      {template.repository && (
        <Text variant="microcopy">Default repo: {template.repository}</Text>
      )}
    </Flex>
  );
}

function TemplateForm({ template, portalId, onSave, onCancel }) {
  const [name, setName] = useState(template?.name || '');
  const [title, setTitle] = useState(template?.title || '');
  const [body, setBody] = useState(template?.body || '');
  const [labels, setLabels] = useState(template?.labels?.join(', ') || '');
  const [repository, setRepository] = useState(template?.repository || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const isEditing = !!template?.id;

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError('Template name is required');
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const labelsArray = labels
        .split(',')
        .map((l) => l.trim())
        .filter((l) => l);

      const templateData = {
        name: name.trim(),
        title: title.trim(),
        body: body.trim(),
        labels: labelsArray,
        repository: repository.trim(),
      };

      const url = isEditing
        ? `${API_BASE_URL}/api/templates/${template.id}?portalId=${encodeURIComponent(portalId)}`
        : `${API_BASE_URL}/api/templates?portalId=${encodeURIComponent(portalId)}`;

      const response = await hubspot.fetch(url, {
        method: isEditing ? 'PUT' : 'POST',
        body: templateData,
      });

      if (response.ok) {
        onSave();
      } else {
        const data = await response.json();
        setError(data.error || 'Failed to save template');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flex direction="column" gap="md">
      <Text format={{ fontWeight: 'bold' }}>
        {isEditing ? 'Edit Template' : 'Create Template'}
      </Text>

      {error && (
        <Alert title="Error" variant="error">
          <Text>{error}</Text>
        </Alert>
      )}

      <Input
        label="Template Name"
        name="name"
        value={name}
        onChange={setName}
        placeholder="e.g., Bug Report"
        required
      />

      <Input
        label="Issue Title"
        name="title"
        value={title}
        onChange={setTitle}
        placeholder="e.g., Bug: {{ticket.subject}}"
      />

      <TextArea
        label="Issue Body"
        name="body"
        value={body}
        onChange={setBody}
        placeholder="Use placeholders like {{ticket.content}} for dynamic content"
      />

      <Input
        label="Default Labels (comma-separated)"
        name="labels"
        value={labels}
        onChange={setLabels}
        placeholder="e.g., bug, from-hubspot"
      />

      <Input
        label="Default Repository (optional)"
        name="repository"
        value={repository}
        onChange={setRepository}
        placeholder="e.g., owner/repo"
      />

      <Flex direction="row" gap="sm">
        <Button variant="primary" size="sm" onClick={handleSubmit} disabled={saving}>
          {saving ? 'Saving...' : isEditing ? 'Update Template' : 'Create Template'}
        </Button>
        <Button variant="secondary" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </Flex>
    </Flex>
  );
}

export default TemplateSettings;
