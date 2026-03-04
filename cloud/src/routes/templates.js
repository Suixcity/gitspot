const express = require('express');
const router = express.Router();

const firestore = require('../services/firestore');

/**
 * GET /api/templates
 * Get all templates for the portal
 */
router.get('/', async (req, res, next) => {
  try {
    // Support both query parameter and header for portal ID
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';
    const templates = await firestore.getTemplates(portalId);

    res.json({ templates });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/templates/:templateId
 * Get a single template
 */
router.get('/:templateId', async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const template = await firestore.getTemplate(templateId);

    if (!template) {
      return res.status(404).json({
        error: 'Template not found',
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    res.json({ template });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/templates
 * Create a new template
 */
router.post('/', async (req, res, next) => {
  try {
    // Support both query parameter and header for portal ID
    const portalId = req.query.portalId || req.headers['x-hubspot-portal-id'] || 'default';
    const { name, title, body, labels, assignees, repository } = req.body;

    if (!name) {
      return res.status(400).json({
        error: 'Template name is required',
        code: 'MISSING_NAME',
      });
    }

    const template = await firestore.createTemplate(portalId, {
      name,
      title,
      body,
      labels,
      assignees,
      repository,
    });

    res.status(201).json({ template });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/templates/:templateId
 * Update a template
 */
router.put('/:templateId', async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const { name, title, body, labels, assignees, repository } = req.body;

    // Check template exists
    const existing = await firestore.getTemplate(templateId);
    if (!existing) {
      return res.status(404).json({
        error: 'Template not found',
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    const updates = {};
    if (name !== undefined) updates.name = name;
    if (title !== undefined) updates.title = title;
    if (body !== undefined) updates.body = body;
    if (labels !== undefined) updates.labels = labels;
    if (assignees !== undefined) updates.assignees = assignees;
    if (repository !== undefined) updates.repository = repository;

    const template = await firestore.updateTemplate(templateId, updates);

    res.json({ template });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/templates/:templateId
 * Delete a template
 */
router.delete('/:templateId', async (req, res, next) => {
  try {
    const { templateId } = req.params;

    // Check template exists
    const existing = await firestore.getTemplate(templateId);
    if (!existing) {
      return res.status(404).json({
        error: 'Template not found',
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    await firestore.deleteTemplate(templateId);

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/templates/:templateId/preview
 * Preview a template with placeholder substitution
 */
router.post('/:templateId/preview', async (req, res, next) => {
  try {
    const { templateId } = req.params;
    const { ticketData } = req.body;

    const template = await firestore.getTemplate(templateId);
    if (!template) {
      return res.status(404).json({
        error: 'Template not found',
        code: 'TEMPLATE_NOT_FOUND',
      });
    }

    // Replace placeholders with ticket data
    const replacePlaceholders = (text, data) => {
      if (!text) return text;

      return text
        .replace(/\{\{ticket\.id\}\}/g, data.id || '')
        .replace(/\{\{ticket\.subject\}\}/g, data.subject || '')
        .replace(/\{\{ticket\.content\}\}/g, data.content || '')
        .replace(/\{\{ticket\.priority\}\}/g, data.priority || '')
        .replace(/\{\{ticket\.status\}\}/g, data.status || '')
        .replace(/\{\{ticket\.contact_email\}\}/g, data.contact_email || '')
        .replace(/\{\{ticket\.contact_name\}\}/g, data.contact_name || '')
        .replace(/\{\{ticket\.company_name\}\}/g, data.company_name || '')
        .replace(/\{\{ticket\.created_date\}\}/g, data.created_date || '')
        .replace(/\{\{ticket\.url\}\}/g, data.url || '');
    };

    const preview = {
      title: replacePlaceholders(template.title, ticketData || {}),
      body: replacePlaceholders(template.body, ticketData || {}),
    };

    res.json({ preview });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
