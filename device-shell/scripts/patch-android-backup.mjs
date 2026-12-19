// Patches the generated Android project so Auto Backup keeps the VTA identity
// data (getFilesDir()/p2pts) but drops the re-copied Node.js runtime. The runtime
// is hundreds of MB and would blow Android's ~25 MB backup budget, silently
// dropping the VTA data that actually matters. Run after `cap sync android`.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
const resXml = join(root, 'android', 'app', 'src', 'main', 'res', 'xml');

const BACKUP_RULES = `<?xml version="1.0" encoding="utf-8"?>
<full-backup-content>
    <exclude domain="file" path="capawesome_nodejs/" />
</full-backup-content>
`;

const DATA_EXTRACTION_RULES = `<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
    <cloud-backup>
        <exclude domain="file" path="capawesome_nodejs/" />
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
  writeFileSync(manifestPath, manifest);
}
console.log('[patch-android-backup] Android Auto Backup rules applied.');