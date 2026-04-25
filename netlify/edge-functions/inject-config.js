/**
 * SAINT STAMP — Netlify Edge Function
 * inject-config.js
 *
 * Intercepts every HTML page request and injects the Supabase
 * connection details (stored as Netlify environment variables)
 * into a <script> tag before the page reaches the browser.
 *
 * This keeps secrets out of source code while making them
 * available to auth.js and stamps.js at runtime via window.*
 *
 * NexTech St. Helena Ltd
 */

export default async (request, context) => {

  // Let Netlify process the request first
  const response = await context.next();

  // Only modify HTML pages — leave CSS, JS, images untouched
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/html')) {
    return response;
  }

  // Read the HTML body
  const html = await response.text();

  // Pull environment variables set in the Netlify dashboard
  const supabaseUrl  = Netlify.env.get('SUPABASE_URL')      || '';
  const supabaseAnon = Netlify.env.get('SUPABASE_ANON_KEY') || '';

  // Safety check — if either variable is missing, log a warning
  // and serve the page anyway (app will show auth errors gracefully)
  if (!supabaseUrl || !supabaseAnon) {
    console.warn('[inject-config] SUPABASE_URL or SUPABASE_ANON_KEY is not set in Netlify environment variables.');
  }

  // Build the config script block
  const configScript = `
  <!-- Saint Stamp: Supabase config injected by Netlify edge function -->
  <script>
    window.SUPABASE_URL  = '${supabaseUrl}';
    window.SUPABASE_ANON = '${supabaseAnon}';
  </script>`;

  // Inject just before </head> so the values are available
  // before app.js, auth.js and stamps.js execute
  const modifiedHtml = html.replace('</head>', configScript + '\n</head>');

  // Return the modified page with the same status and headers
  return new Response(modifiedHtml, {
    status:  response.status,
    headers: response.headers,
  });
};

// Apply this function to all routes
export const config = { path: '/*' };
