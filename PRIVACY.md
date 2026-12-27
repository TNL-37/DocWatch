# DocWatch Privacy Policy

Last updated: December 27, 2026

DocWatch is a personal web application for tracking changes in files and links selected or uploaded by the user.

## Data Accessed
- Google account email, name, and profile picture (for sign-in).
- Read-only access to Google Drive, Docs, and Sheets files via `https://www.googleapis.com/auth/drive.readonly`.
- Files uploaded directly by the user (`.docx`, `.xlsx`, `.csv`, `.pdf`, `.txt`).

## How Data Is Used
- Detect content changes and store compressed version snapshots and diffs under the user's account.
- Send only detected diffs to the Gemini API to generate plain-English change summaries.
- Maintain background change monitoring using server-side push notifications and scheduled checks.

## Storage and Security
- Each user can access only their own data using row-level security.
- Google OAuth tokens are encrypted at rest (AES-256-GCM) and kept server-side only.
- Data is not sold or shared with advertisers.

## Data Removal
- Users can remove individual tracked files or delete their entire account (including stored files, history, and Google tokens) inside DocWatch Settings.
- Users may also revoke DocWatch access anytime from their Google Account security settings.

## Contact
- Repository: https://github.com/TNL-37/DocWatch
