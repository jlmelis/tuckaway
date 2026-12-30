# Tuckaway

A shared notebook for families and small teams, running on your own Cloudflare account.
Tuck it away. Find it together.

- Notes with headings, lists, links, checklists, tags, photos and files
- Search across every notebook you can open
- Notebooks with colors, groups and favorites, plus tags, sorting, and moving or tagging many notes at once
- Notebooks you share by person: owner, can edit, can view
- Installs to your phone's home screen, works offline, and saves when you're back
- History for every note. If two people edit at once, the newest save wins and the other is kept
- Trash with a 30-day safety net
- Brings in `.enex` files, and exports everything as a zip of plain text notes

## Set it up

You need a Cloudflare account. File storage (R2) asks for a payment method, even if you stay inside the free allowance.

### 1. Put it on Cloudflare

**With a button:**

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/jlmelis/tuckaway)

Cloudflare copies the code to your own GitHub and Cloudflare accounts, and creates the database and file storage.

**Or from a computer** with Node 22 or newer:

    npm install
    npx wrangler login
    npm run deploy

### 2. Turn on sign-in

Until you do this, Tuckaway shows everyone a "One step left" page and nothing else.

1. In the Cloudflare dashboard, open **Workers & Pages** and choose **tuckaway**.
2. Open the **Access** tab and protect this Worker. Choose **All traffic**.
3. For the policy, choose **Cloudflare account** for now, so only you can get in.

### 3. Sign in first

Open your Tuckaway address and sign in. **The first person to sign in becomes the admin**, so do this before you let anyone else in.

### 4. Let people in

**Once:** turn on emailed sign-in codes, so people don't need a Cloudflare account. In the Cloudflare dashboard, go to **Zero Trust > Integrations > Identity providers**, choose **Add new identity provider**, then **One-time PIN**.

**Once:** in Zero Trust, open the Access application for this Worker and add a second policy next to the *Cloudflare account* one:

- Action: **Allow**
- Include: **Emails**, then each person's address

In the same application, open **Login methods** and turn on **Accept all available identity providers**, or add One-time PIN to its list. Then **Save** the application: a policy you've added isn't active until you do.

**Make it one step (recommended):** in Tuckaway, open **Settings > People > Set it up**. You create one Cloudflare key and save it on the Worker as a secret called `CF_API_TOKEN`. From then on, adding or removing someone in Tuckaway also updates that Emails policy.

The key needs *Access: Apps and Policies, Edit* for your account and nothing else. Tuckaway only changes the email list on this app's own policy, and refuses if that policy is shared with other apps. If it can't tell which account to use, add your account ID as a second secret, `CF_ACCOUNT_ID`.

**Without the key, for each new person:**

1. Add their address to that Emails policy. This gets them through the front door.
2. In Tuckaway, open a notebook, choose **Share**, and add the same address. This decides what they see. After that, they show up by name whenever you share another notebook.

If someone never gets their code, their address is probably missing from the policy or misspelled. Cloudflare's page says a code was sent either way.

Cloudflare Access is free for up to 50 people.

## Who can do what

| | Admin | Notebook owner | Can edit | Can view |
|---|---|---|---|---|
| Add or remove people in Tuckaway | Yes | | | |
| Share, rename or delete a notebook | Own ones only | Yes | | |
| Write, move and delete notes | Own ones only | Yes | Yes | |
| Read notes, files and history | Own ones only | Yes | Yes | Yes |

The admin can't open other people's private notebooks in the app. Whoever controls the Cloudflare account can read the database directly, so choose that person with care.

When you remove someone, also take them out of the Access policy. Notebooks they shared pass to the admin.

## Bringing in old notes

Export a notebook as an `.enex` file from your old app, then use **Settings > Bring in old notes**. It goes into a new private notebook. Text, checklists, tags, dates and attachments up to 25 MB come across. Colors, fonts and text you had encrypted don't, and tables become plain rows. Importing the same file twice makes two copies.

## Good to know

- There is no automatic backup beyond Cloudflare's own database recovery. Use **Export everything** now and then.
- Offline, you can read notes you've opened on that device and write new ones. Photos and full search need a connection.
- Notes you've opened are kept in the browser. Use **Sign out** on a shared computer to clear them.
- The typeface loads from Google Fonts. To avoid that, delete its line in `ui/index.html`.

## Updates

When a new version is deployed, open copies of the app show a banner with an **Update** button within about 15 seconds. Nothing typed is lost.

## Changing the code

There are no libraries to learn: `src/index.js` is the server, `ui/` is what people see.

    npm test                 # server tests, nothing to install
    npm run build            # needed after editing ui/
    node test/serve.mjs      # try it at http://localhost:8788/?as=sam (nothing is saved)
