// Generated official documents are staff-only. Keep legacy client URLs
// returning a predictable denial, including HEAD requests.
export function denyClientOfficialDocument(req, res) {
  return res.set('Cache-Control', 'private, no-store').status(403).json({
    success: false,
    code: 'DOCUMENT_ADMIN_ONLY',
    message: 'Official documents are available to authorized terminal staff only.',
    errors: [],
  });
}
