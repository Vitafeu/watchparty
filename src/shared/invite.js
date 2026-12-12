/**
 * @file Invitation links (pure module, shared by main and renderer).
 *
 * Chat apps (Discord, WhatsApp…) only make http(s) links clickable, so an invitation is a
 * link to a small static page (docs/join/index.html, served by GitHub Pages) that opens
 * watchparty://join/<code>. The code is in the fragment (#…), which browsers never send to
 * the server: GitHub does not see it, and neither does a chat app building a link preview.
 */

export const INVITE_PAGE = 'https://vitafeu.github.io/watchparty/join/'

/**
 * @param {string} code Room code (formatted or not).
 * @returns {string} Clickable invitation link.
 */
export const inviteLink = (code) => `${INVITE_PAGE}#${code}`
