# Riverstone Landscapes & Finishes

A responsive, lead-focused website for a Nairobi landscaping company. The site presents Riverstone's services and real project photography through a distinctive editorial design, then turns interest into a structured WhatsApp service request.

## Highlights

- Premium responsive homepage with clear service positioning
- Detailed services page covering design, construction and maintenance
- Filterable project mosaic using Riverstone's real portfolio images
- Full-screen, keyboard-accessible gallery viewer
- Quote form that creates a complete WhatsApp enquiry
- Working phone, email, WhatsApp and Instagram links
- Accessible navigation, focus states, semantic structure and reduced-motion support
- SEO descriptions and mobile theme styling

## Run locally

The production website lives in the `landscape` directory and requires no build step.

```bash
cd landscape
python -m http.server 8000
```

Open `http://localhost:8000` in a browser.

## Main files

- `landscape/index.html` — homepage
- `landscape/services.html` — complete service catalogue
- `landscape/gallery.html` — filterable project gallery
- `landscape/contact.html` — quote and contact experience
- `landscape/assets/site.css` — shared visual system and responsive styles
- `landscape/assets/site.js` — navigation, animations, gallery and quote interactions
- `landscape/admin.html` — owner photo manager
- `landscape/assets/admin.js` — sign-in and photo editing workflow
- `landscape/assets/image-tools.js` — image preparation and verified photo updates
- `landscape/reset-password.html` — owner password recovery page
- `landscape/assets/password-reset.js` — recovery-link validation and password update

## Update website photos

The owner can replace website photos from a phone or computer without editing code.

1. Open `admin.html` on the deployed website and sign in with the existing owner account.
2. Choose the page, then find the photo you want to replace.
3. Select **Change photo**, choose a new image from your device, and check its preview. Selecting a file does not change the live website.
4. Select **Save photo** and wait for the saved confirmation before leaving the page.
5. Open the website to check the result. Visitors see saved changes when they next load the page.

Each position is managed separately, including the large banner images. Replacing a photo in one position does not automatically replace other positions that originally used the same file.

To undo a custom photo, select **Use original photo** for that position and confirm. This returns to the website's original photo, rather than an earlier custom upload. To discard an unsaved selection, select **Cancel**, then **Discard preview**. The live photo stays the same.

Use a JPG, PNG, WebP or AVIF file up to 12 MB. The manager prepares large images for the website before saving them.

The manager uses the existing Supabase owner account, image storage and shared photo settings. Saved changes are shared with visitors; they are not a preview stored only in the owner's browser. The account must already have permission to manage the site's photos. This website update does not create an owner account or change the database's access rules.

## Recover the owner password

1. Open `admin.html` and choose **Forgot password?** to request a recovery link for `theriverstonefinishes@gmail.com`.
2. Check that mailbox, including spam, and open the link in the latest password recovery email.
3. On the recovery page, enter a new password of at least eight characters and enter it again to confirm.
4. Save the new password, then return to the photo manager and sign in with it.

If a link is invalid or expired, request a new one from the sign-in page. Opening the recovery page directly does not authorize a password change. The recovery flow uses the existing owner account and does not create a new account.

### Password recovery deployment settings

In Supabase **Authentication → URL Configuration**, allow this exact redirect URL:

```text
https://22koki.github.io/Landscape_web/reset-password.html
```

Keep the password recovery email template's link pointed at `{{ .ConfirmationURL }}` so Supabase verifies the recovery link before returning the owner to the website. A direct link to the reset page does not contain the required recovery session. See [redirect URL configuration](https://supabase.com/docs/guides/auth/redirect-urls) and [email templates](https://supabase.com/docs/guides/auth/auth-email-templates).

Email delivery must also be configured. Supabase's default mail service sends only to pre-authorized addresses belonging to the project's organization team; production delivery to other recipients requires custom SMTP. Ensure the owner mailbox is an authorized recipient for the configured service. These website files do not configure SMTP or confirm that a recovery email has been delivered. See [Supabase email delivery requirements](https://supabase.com/docs/guides/auth/auth-smtp).

## Contact configuration

The primary WhatsApp number is configured as `+254 725 429 407` in the page links and `landscape/assets/site.js`. The secondary telephone number is `+254 721 728 539`.

If either business number changes, update the visible text, `tel:` links and `wa.me` links together.

## Deployment

This is a static site. Deploy the `landscape` directory to GitHub Pages, Netlify, Vercel or any static hosting provider.

## Image notes

The active pages use the original photographs in `landscape/assets/images`. Saved owner replacements are loaded from the configured image storage; the originals remain available for restoring a position. CSS `object-fit` keeps photographs within each page's layout.

## Verify photo updates and password recovery

Run the focused file validation, image sizing, save/restore safety and password recovery checks with Node.js:

```bash
node --test tests/owner-images.test.cjs tests/password-recovery.test.cjs
```

