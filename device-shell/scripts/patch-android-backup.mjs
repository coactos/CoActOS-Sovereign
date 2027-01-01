// Patches the generated Android project so Auto Backup keeps the person's data
// (getFilesDir()/p2pts) but not their keys (backup-exclusions.mjs) and not the re-copied
// Node.js runtime. A transfer straight to a new phone (Android 12+) keeps the keys. The runtime
// is hundreds of MB and would blow Android's ~25 MB backup budget, silently
// dropping the VTA data that actually matters. Run after `cap sync android`.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANDROID } from './backup-exclusions.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const resXml = join(root, 'android', 'app', 'src', 'main', 'res', 'xml');

const exclude = (indent) => [['file', 'capawesome_nodejs/'], ...ANDROID].map(([domain, path]) => `${indent}<exclude domain="${domain}" path="${path}" />`).join('\n');

// Android 11 and older: one set of rules for both kinds of backup, so a transfer needs the 24 words too.
const BACKUP_RULES = `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
${exclude('    ')}
</full-backup-content>
`;

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
${exclude('        ')}
    </cloud-backup>
    <device-transfer>
        <exclude domain="file" path="capawesome_nodejs/" />
    </device-transfer>
</data-extraction-rules>
`;

mkdirSync(resXml, { recursive: true });
writeFileSync(join(resXml, 'backup_rules.xml'), BACKUP_RULES);
writeFileSync(join(resXml, 'data_extraction_rules.xml'), DATA_EXTRACTION_RULES);

let manifest = readFileSync(manifestPath, 'utf8');
if (!manifest.includes('android:dataExtractionRules=')) {
  if (manifest.includes('android:allowBackup=')) {
    manifest = manifest.replace(
      'android:allowBackup="true"',
      'android:allowBackup="true"\n        android:dataExtractionRules="@xml/data_extraction_rules"\n        android:fullBackupContent="@xml/backup_rules"',
    );
  } else {
    manifest = manifest.replace(
      '<application',
      '<application\n        android:allowBackup="true"\n        android:dataExtractionRules="@xml/data_extraction_rules"\n        android:fullBackupContent="@xml/backup_rules"',
    );
  }
}
// Which icon a notification has (patch-icons.mjs draws it).
if (!manifest.includes('default_notification_icon')) {
  manifest = manifest.replace('</application>', '    <meta-data android:name="com.google.firebase.messaging.default_notification_icon" android:resource="@drawable/ic_stat_news" />\n    </application>');
}
// The app opens coactos:// links, such as the button on an organization's public page.
if (!manifest.includes('android:scheme="coactos"')) {
  const end = manifest.indexOf('</activity>');
  if (end < 0) throw new Error('patch-android-backup: AndroidManifest.xml has no activity to open coactos:// links.');
  const at = manifest.lastIndexOf('\n', end) + 1;
  manifest = `${manifest.slice(0, at)}            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="coactos" />
            </intent-filter>
${manifest.slice(at)}`;
}
writeFileSync(manifestPath, manifest);

// The app draws behind the status bar and the navigation bar, as Android 15 and later always do.
// Without it, older versions keep both strips white in dark mode, and leave room for the keyboard twice.
const activityPath = join(root, 'android', 'app', 'src', 'main', 'java', 'org', 'coactos', 'sovereign', 'MainActivity.java');
if (!readFileSync(activityPath, 'utf8').includes('EdgeToEdge.enable(this)')) {
  writeFileSync(activityPath, `package org.coactos.sovereign;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // After the above, which sets the theme: asking sooner would fix the window to the launch theme, with a title bar.
        EdgeToEdge.enable(this);
    }
}
`);
}
console.log('[patch-android-backup] Android Auto Backup rules, links and edges applied.');