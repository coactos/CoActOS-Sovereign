# Backups of your CoActOS server

Your server holds everything your organization has: its members, decisions, agreements, documents and its own
identity. If the computer breaks and there is no backup, all of that is gone.

This guide sets up a copy every night, in a place you choose. It takes about fifteen minutes, once.

If someone else hosts your server, they look after this. You can see the last backup in the app, under
**Organization info → Backups**.

## How it works

- Every night at 3:15 the server's data is copied, **locked with a key**, and sent to the place you chose.
- The key that opens the backups is not kept on the server. Whoever stores the backups can't read them, and
  neither can someone who breaks into the server.
- The newest 30 backups are kept.
- The app shows organization admins when the last good backup was. They get a notice when there has been none for
  two days.

## 1. Choose a place

| Place | Good to know |
|---|---|
| **Cloudflare R2**, **Backblaze B2** | Storage you rent, made for this. The simplest to keep running. Both have an amount you can use for free, which is enough for most organizations. |
| **Amazon S3**, **Google Cloud Storage** | The same kind of storage. A good choice if you already have an account there. |
| **Another service that works like S3** | Many hosting companies have one, for example Hetzner, DigitalOcean, Wasabi or Scaleway. |
| **OneDrive**, **Dropbox** | Uses the space you have already. You sign in once in a browser. |
| **Google Drive** | Also uses the space you have. Google asks you to register a "client ID" first, which makes it the longest to set up. |
| **A folder on this computer** | An external disk or a network drive. Nothing leaves the building, so a fire or a theft can take the backups too. |

If you have no preference, take Cloudflare R2 or Backblaze B2: there is nothing to sign in to again later.

Look up what a place costs on its own site before you choose. Backups are small: usually a few megabytes each,
and more when people share many pictures and files.

Use an account that belongs to the organization, not to one person who may leave.

## 2. Get what that place needs

Keep this page open next to the setup, which asks for these things one by one.

### Cloudflare R2

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), open **R2** and create a bucket. Leave it private.
2. On the R2 overview, open **Manage API tokens** and create one with **Object Read & Write**, applied to
   **that bucket only**.
3. Keep the page open. It shows the **Access Key ID**, the **Secret Access Key** and the **endpoint** once.

### Amazon S3

1. In the [S3 console](https://console.aws.amazon.com/s3/), create a bucket. Leave "Block all public access" on.
   Note its **region**, such as `us-west-2`.
2. In [IAM](https://console.aws.amazon.com/iam/), create a policy with this text. Put your bucket's name in both places:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [{
       "Effect": "Allow",
       "Action": ["s3:ListBucket", "s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
       "Resource": ["arn:aws:s3:::YOUR-BUCKET", "arn:aws:s3:::YOUR-BUCKET/*"]
     }]
   }
   ```
3. Create a user without access to the console, give it that policy, and create an **access key** for it.

### Google Cloud Storage

1. In the [Cloud Storage console](https://console.cloud.google.com/storage), create a bucket. Leave public access
   prevention on.
2. Create a service account, and on the bucket's **Permissions** give it the role **Storage Object Admin**.
3. Open **Settings → Interoperability** and create a key for that service account. You get an **access key** and a
   **secret**. The secret is shown once.

### Backblaze B2

1. Create a **private** bucket. Its page shows the **endpoint**, such as `s3.us-west-004.backblazeb2.com`.
2. In the bucket's **Lifecycle Settings**, choose **Keep only the last version of the file**. Otherwise backups that
   were deleted go on taking space.
3. Under **Application Keys**, add a new key for that bucket only, with **Read and Write**, and allow it to list all
   bucket names. The master key does not work here.
4. The **keyID** is the access key ID, and the **applicationKey** is the secret. It is shown once.

### Another service that works like S3

You need a private bucket, its **endpoint** (an address that starts with `https://`), the **region** if the service
has one, and an access key with its secret. Limit the key to that bucket if you can.

### OneDrive

Nothing to prepare. The setup shows a link, and you sign in to Microsoft in your browser. With a work account, an
administrator of your Microsoft 365 may have to allow it.

The program that sends the backups is called `rclone`, and that is the name Microsoft shows. It gets access to the
whole drive, because Microsoft offers nothing narrower for it. For this reason, use an account made for the
organization. The backups go in a folder called **CoActOS backups**.

### Dropbox

The same as OneDrive: a link, a sign-in, and a folder called **CoActOS backups**. It also gets access to all of that
Dropbox.

### Google Drive

Google wants every program that uses Drive to be registered, and you register this one for yourself. It is free.
Here the backups only get access to what they put there themselves, not to the rest of your Drive.

1. Open the [Google Cloud console](https://console.cloud.google.com) and create a project, for example "Backups".
2. Search for **Google Drive API** and press **Enable**.
3. Open **Google Auth Platform** (also called the OAuth consent screen) and press **Get started**. Give it a name and
   your email address. For the audience, choose **Internal** if you have Google Workspace, and **External** if not.
4. Under **Clients**, create a client of the type **Desktop app**. It shows the **client ID** and the **client secret**.
5. Only for **External**: under **Audience**, press **Publish app**. **Don't skip this.** While it says "Testing",
   Google ends the sign-in after seven days, and the backups stop. If the button is grey, fill in a home page and a
   privacy policy address under **Branding** first. Your organization's own website will do.

Google may warn that the app is not verified. It is your own, so you can go on. The backups go in a folder called
**CoActOS backups**.

### A folder on this computer

An external disk that stays connected, or a network drive that is always there. Make a folder for the backups on it.
The setup asks for its full path. On a Mac you can drag the folder into the Terminal window instead of typing it. On
Windows, write `D:\Backups` as `/d/Backups`.

- If the disk is not connected at night, that backup fails, and nothing is written elsewhere instead.
- The setup warns you when the folder is on the same disk as the server itself. Such a backup helps when someone
  deletes something by mistake, but not when the disk breaks.
- **On a Mac**, the system may ask whether the backup may use the disk. Allow it. If it said no before, open
  **System Settings → Privacy & Security → Full Disk Access**, add `/bin/sh` (press Command, Shift and G to type it),
  and run the setup again. That lets every background script of this kind read your files, so an external service is
  the better choice if you don't want that.
- A folder that iCloud, Dropbox or Google Drive keeps in step also works. The backup is then only as safe as that
  program: CoActOS can tell that the file is in the folder, not that it was uploaded.

## 3. Run the setup

On the computer your server runs on, in the folder `deploy` of CoActOS:

```bash
./offsite-setup.sh              # on a Mac, or in Git Bash on Windows
sudo ./offsite-setup.sh         # on Linux, which lets only an administrator add the nightly run
```

On Linux, put `sudo` in front of the other `offsite` commands in this guide too.

It asks which place you want and what that place needs. When you paste a secret, nothing appears on the screen.

Then it asks for a **public backup key**. The first time, press Enter, and it makes a new pair of keys. If you
have done this before on another computer, you can paste that public key and use one pair for all of them.

For OneDrive, Dropbox and Google Drive it shows a link that starts with `http://127.0.0.1:53682`. Open it in a browser
on that same computer. If your server has no browser, connect to it from your own computer like this, in a second
terminal, and open the link on your own computer:

```bash
ssh -L 53682:localhost:53682 you@your-server
```

At the end it makes the first backup and, with a new key, reads it back to see that it is whole.

## 4. Save the private key

This is the step that matters most. The setup made a file called `coactos-backup-key.txt` in your home folder.
**Nobody can open your backups without it**, you included, and nobody can make it again.

1. Put its text in your organization's password manager. Two people should be able to get to it.
2. Delete the file from the server.

## Did it work?

In the app, open **Organization info → Backups**. It shows the last good one. On the server:

```bash
./offsite-backup.sh                                # make one now
./offsite-restore.sh <project>                     # which backups there are
```

`<project>` is `COMPOSE_PROJECT_NAME` in `deploy/.env`, or `coactos` if that isn't there.

To be sure that a backup can be restored, put the private key back in `~/coactos-backup-key.txt` and run this. It
changes nothing. Do it once in a while, and delete the key file again afterwards:

```bash
./offsite-restore.sh <project> latest --check
```

## When you need a backup

1. If the computer is lost, set up a new one with [the README](../README.md#install-it), with the same address
   (`COACTOS_DOMAIN`), up to and including **Start**. Don't claim it.
2. Run `./offsite-setup.sh` with the same place. For the key, paste the public one. It is in the private key's file,
   behind "public key". The setup then also makes a backup of the still empty server, so in the next step don't use
   `latest`: take the newest one from before today.
3. Put the private key in `~/coactos-backup-key.txt`, then:

   ```bash
   ./offsite-restore.sh <project>              # which backups there are
   ./offsite-restore.sh <project> <backup>     # restores it, and asks first
   ```

You can also download a backup from the place yourself and give its file:

```bash
./offsite-restore.sh <project> ./20270101T031500Z.tar.gz.age
```

People's own identities are on their phones, not on the server. A backup can't bring them back, and losing the server
doesn't lose them. Each person has their own recovery words.

## When backups stop

The app says so after two days. Look at what went wrong:

- on Linux: `journalctl -u coactos-offsite-backup`
- on a Mac or Windows: `~/.config/coactos/offsite.log`

The usual reasons: Docker was not running, the computer was off, a disk was not connected, the space is full, or a
password change ended the sign-in. For the last one, run `./offsite-setup.sh` again.

## Another place later

Run `./offsite-setup.sh` again and choose the new place. The old backups stay where they are, and are not
deleted by themselves any more. Remove them when you no longer need them.

## For the technically curious

The backups are encrypted with [age](https://age-encryption.org) and sent with [rclone](https://rclone.org). If they
are not installed, both run in a small Docker image. The setup makes the classic kind of age key (X25519), which every
version of age can use. Its newer kind also withstands future quantum computers. If you want that, make a key yourself
with age 1.3 or later, on a computer that has it installed. Its public part is about 2,000 characters long, too long
to paste into some terminals: put it in `AGE_RECIPIENT` in `~/.config/coactos/offsite.env` instead.
