/** The phone's own backup must not hold a key: both platforms' rules, as the patch scripts write them. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'device-shell');
const SECRET = ['p2pts/coactos-secrets.json', 'p2pts/coactos-secrets.json.new', 'p2pts/vta/', 'p2pts/contexts/', 'p2pts/coactos-restore/', 'p2pts/coactos-before-restore/', 'p2pts/coactos-backup.tmp'];

function inCopy(files: Record<string, string>, script: string): (f: string) => string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exclusions-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  for (const d of ['scripts', 'patches']) fs.cpSync(path.join(SHELL, d), path.join(dir, d), { recursive: true });
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
  for (let i = 0; i < 2; i++) {
    const r = spawnSync(process.execPath, [path.join(dir, 'scripts', script)], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  }
  return (f) => fs.readFileSync(path.join(dir, f), 'utf8');
}

test('Android: no key in a cloud backup; a transfer straight to a new phone keeps them', () => {
  const start = 'android/app/src/main/java/org/coactos/sovereign/MainActivity.java';
  const read = inCopy({ [start]: 'public class MainActivity extends BridgeActivity {}', 'android/app/src/main/AndroidManifest.xml': '<manifest><application android:allowBackup="true">\n        <activity>\n        </activity>\n    </application></manifest>' }, 'patch-android-backup.mjs');
  const excluded = (xml: string) => [...xml.matchAll(/<exclude domain="(\w+)" path="([^"]+)" \/>/g)].map((m) => `${m[1]}:${m[2]}`);
  const old = read('android/app/src/main/res/xml/backup_rules.xml');
  const now = read('android/app/src/main/res/xml/data_extraction_rules.xml');
  const cloud = now.slice(now.indexOf('<cloud-backup>'), now.indexOf('</cloud-backup>'));
  for (const rules of [old, cloud]) {
    assert.deepEqual(excluded(rules), ['file:capawesome_nodejs/', ...SECRET.map((p) => `file:${p}`), 'root:app_webview/', 'sharedpref:WSSecureStorageSharedPreferences.xml']);
  }
  assert.deepEqual(excluded(now.slice(now.indexOf('<device-transfer>'))), ['file:capawesome_nodejs/']);
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.match(manifest, /dataExtractionRules="@xml\/data_extraction_rules"/);
  assert.match(manifest, /fullBackupContent="@xml\/backup_rules"/);
  assert.equal(manifest.split('default_notification_icon').length, 2);
  assert.equal(manifest.split('<data android:scheme="coactos" />').length, 2, 'the button on an organization’s page opens the app');
  assert.ok(manifest.indexOf('android:scheme') < manifest.indexOf('</activity>'));
  assert.match(read(start), /super\.onCreate[\s\S]*EdgeToEdge\.enable\(this\)/, 'the app reaches the edges, once its theme is set');
});

test('iPhone: the same files are marked, also in a project patched before', () => {
  const pbx = `\t\t9582B6832FE993A70072D4E8 /* SceneDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 9582B6822FE993A50072D4E8 /* SceneDelegate.swift */; };
\t\t9582B6822FE993A50072D4E8 /* SceneDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = SceneDelegate.swift; sourceTree = "<group>"; };
\t\t\t\t9582B6822FE993A50072D4E8 /* SceneDelegate.swift */,
\t\t\t\t9582B6832FE993A70072D4E8 /* SceneDelegate.swift in Sources */,
\t\t504EC30F1FED79650016851F /* Assets.xcassets in Resources */ = {isa = PBXBuildFile; fileRef = 504EC30E1FED79650016851F /* Assets.xcassets */; };
\t\t504EC30E1FED79650016851F /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };
\t\t\t\t504EC30E1FED79650016851F /* Assets.xcassets */,
\t\t\t\t504EC30F1FED79650016851F /* Assets.xcassets in Resources */,
`;
  const fresh = 'window?.rootViewController = CAPBridgeViewController()\n';
  const before = 'window?.rootViewController = BridgeViewController()\nclass BridgeViewController: CAPBridgeViewController {\n    override func capacitorDidLoad() {\n        bridge?.registerPluginInstance(QrScanPlugin())\n    }\n}\n';
  for (const scene of [fresh, before]) {
    const read = inCopy({ 'ios/App/App/SceneDelegate.swift': scene, 'ios/App/App/AppDelegate.swift': 'class AppDelegate {\n}\n', 'ios/App/App/Info.plist': '<plist version="1.0">\n<dict>\n\t<key>A</key>\n\t<dict>\n\t</dict>\n</dict>\n</plist>\n', 'ios/App/App.xcodeproj/project.pbxproj': pbx }, 'patch-ios-scanner.mjs');
    assert.equal(read('ios/App/App/SceneDelegate.swift').split('BackupExclusions.start()').length, 2);
    assert.equal(read('ios/App/App/AppDelegate.swift').split('.capacitorDidRegisterForRemoteNotifications').length, 2, 'the push token reaches the app');
    const swift = read('ios/App/App/BackupExclusions.swift');
    for (const p of SECRET) assert.ok(swift.includes(`"${p.replace('p2pts/', '')}"`), p);
    assert.match(swift, /library: \[String\] = \["WebKit\/", "SplashBoard\/"\]/);
    assert.equal(read('ios/App/App.xcodeproj/project.pbxproj').split('BackupExclusions.swift in Sources').length, 3);
    assert.equal(read('ios/App/App.xcodeproj/project.pbxproj').split('PrivacyInfo.xcprivacy in Resources').length, 3, 'Apple refuses the app without its privacy file');
    assert.match(read('ios/App/App/Info.plist'), /<\/dict>\n\t<key>CFBundleURLTypes<\/key>[^]*<string>coactos<\/string>[^]*<\/array>\n<\/dict>\n<\/plist>\n$/);
    assert.equal(read('ios/App/App/Info.plist').split('<string>coactos</string>').length, 2);
    assert.match(read('ios/App/App/PrivacyInfo.xcprivacy'), /NSPrivacyAccessedAPICategoryFileTimestamp/);
  }
});
