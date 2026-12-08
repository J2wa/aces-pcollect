export default function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    geminiEnabled: Boolean(process.env.GEMINI_API_KEY),
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    workspaceDomain: (process.env.WORKSPACE_DOMAIN || 'acesintelligence.xyz').trim().toLowerCase(),
    workspacePasswordRequired: Boolean(process.env.WORKSPACE_PASSWORD || process.env.EMPLOYEE_PASSWORD)
  });
}
