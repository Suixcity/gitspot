const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const ticketsRouter = require('./routes/tickets');
const reposRouter = require('./routes/repos');
const webhooksRouter = require('./routes/webhooks');
const authRouter = require('./routes/auth');
const templatesRouter = require('./routes/templates');
const { verifyHubSpotRequest, sanitizeInput } = require('./middleware/security');

const app = express();

// Allowed origins for CORS
const ALLOWED_ORIGINS = [
  // HubSpot UI Extensions
  /^https:\/\/.*\.hubspot\.com$/,
  /^https:\/\/.*\.hubspotusercontent\.com$/,
  /^https:\/\/app\.hubspot\.com$/,
  /^https:\/\/app-eu1\.hubspot\.com$/,
  // GitHub webhooks (no origin header, but handled separately)
  // Local development
  'http://localhost:3000',
  'http://localhost:8080',
];

// CORS configuration
const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (webhooks, server-to-server)
    if (!origin) {
      return callback(null, true);
    }
    // Check if origin matches any allowed pattern
    const isAllowed = ALLOWED_ORIGINS.some((allowed) => {
      if (allowed instanceof RegExp) {
        return allowed.test(origin);
      }
      return allowed === origin;
    });
    if (isAllowed) {
      callback(null, true);
    } else {
      console.warn(`CORS blocked origin: ${origin}`);
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-HubSpot-Portal-Id', 'X-HubSpot-User-Id', 'X-GitHub-Event', 'X-GitHub-Delivery', 'X-Hub-Signature-256'],
};

// Rate limiting configuration
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 100, // 100 requests per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later', code: 'RATE_LIMITED' },
  skip: (req) => {
    // Skip rate limiting for webhook endpoints (they have their own validation)
    return req.path.startsWith('/api/webhooks');
  },
});

// Security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"], // Needed for OAuth callback page
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
    },
  },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));

app.use(cors(corsOptions));
app.use(apiLimiter);
app.use(express.json());

// Security middleware for request validation
app.use(verifyHubSpotRequest);
app.use(sanitizeInput);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// Routes
app.use('/api/auth', authRouter);
app.use('/api/tickets', ticketsRouter);
app.use('/api/repos', reposRouter);
app.use('/api/webhooks', webhooksRouter);
app.use('/api/templates', templatesRouter);

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal server error',
    code: err.code || 'INTERNAL_ERROR',
  });
});

// Export for Cloud Functions
exports.api = app;

// Export webhooks handler separately
exports.webhooks = require('./webhooks');
