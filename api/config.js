export default function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  const limitRaw = Number(process.env.SUPABASE_STORAGE_LIMIT_MB);
  const supabaseStorageLimitMb = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 1024;
  const warnRaw = Number(process.env.SUPABASE_STORAGE_WARN_PCT);
  const supabaseStorageWarnPct = Number.isFinite(warnRaw) ? Math.min(98, Math.max(1, warnRaw)) : 80;
  const blockRaw = Number(process.env.SUPABASE_STORAGE_BLOCK_PCT);
  const supabaseStorageBlockPct = Number.isFinite(blockRaw)
    ? Math.min(100, Math.max(supabaseStorageWarnPct + 1, blockRaw))
    : Math.min(100, Math.max(supabaseStorageWarnPct + 1, 95));

  res.status(200).json({
    supabaseUrl: process.env.SUPABASE_URL || '',
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
    geminiEnabled: Boolean(process.env.GEMINI_API_KEY),
    geminiModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    workspaceDomain: (process.env.WORKSPACE_DOMAIN || 'acesintelligence.xyz').trim().toLowerCase(),
    workspacePasswordRequired: Boolean(process.env.WORKSPACE_PASSWORD || process.env.EMPLOYEE_PASSWORD),
    supabaseStorageLimitMb,
    supabaseStorageWarnPct,
    supabaseStorageBlockPct
  });
}
