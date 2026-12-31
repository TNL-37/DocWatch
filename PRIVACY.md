# DocWatch Privacy Policy

Last updated: December 31, 2026

DocWatch is a personal web application for tracking changes in files and links selected or uploaded by the user.

## Data Accessed
- Google account email, name, and profile picture (for sign-in).
- Selected Google Drive, Docs, and Sheets files chosen by the user via Google Picker using the `https://www.googleapis.com/auth/drive.file` scope (DocWatch does not request full-Drive read access).
- Files uploaded directly by the user (`.docx`, `.xlsx`, `.csv`, `.pdf`, `.txt`).

## How Data Is Used
- Detect content changes and store compressed version snapshots and diffs under the user's account.
- Send detected change metadata (file name, type, edit timestamp, author display name, and diff snippets) to the Gemini API to generate plain-English change summaries.
- Maintain background change monitoring using server-side push notifications and scheduled checks.

## Storage and Security
- Each user can access only their own data using row-level security.
- Google OAuth tokens are encrypted at rest (AES-256-GCM) and kept server-side only.
- Data is not sold or shared with advertisers.

## Data Removal
- Users can remove individual tracked files inside DocWatch.
- Users can disconnect Google Drive inside DocWatch Settings to revoke access and clear stored Google OAuth tokens.
- Users may also revoke DocWatch access anytime from their Google Account security settings.
- Users can permanently delete their entire account inside DocWatch Settings (Delete account). Confirming deletion revokes connected Google OAuth tokens, stops active Drive watch channels, removes stored files and snapshots, and deletes the user record and cascaded database rows.

## Contact
- Repository: https://github.com/TNL-37/DocWatch
