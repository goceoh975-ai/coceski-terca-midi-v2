import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const androidPublicDir = path.join(rootDir, 'android/app/src/main/assets/public');
const androidResDir = path.join(rootDir, 'android/app/src/main/res');

const skipBuild = process.argv.includes('--skip-build') && fs.existsSync(path.join(distDir, 'index.html'));

if (!skipBuild) {
  console.log('[prepare-native] Building Vite app with relative paths (./)...');
  execSync('npx vite build', {
    cwd: rootDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_NATIVE_BUILD: 'true',
    },
  });
}

const distIndexPath = path.join(distDir, 'index.html');
if (fs.existsSync(distIndexPath)) {
  let html = fs.readFileSync(distIndexPath, 'utf8');
  html = html
    .replace(/href="\/icon\.png"/g, 'href="./icon.png"')
    .replace(/href="\/icon\.svg"/g, 'href="./icon.svg"')
    .replace(/href="\/apple-touch-icon\.png"/g, 'href="./apple-touch-icon.png"');
  fs.writeFileSync(distIndexPath, html, 'utf8');
}

// Sync dist/ into Android assets/public/
fs.rmSync(androidPublicDir, { recursive: true, force: true });
fs.mkdirSync(androidPublicDir, { recursive: true });
fs.cpSync(distDir, androidPublicDir, { recursive: true, force: true });

// Sync launcher icons into Android mipmap folders
const icon512 = path.join(rootDir, 'public/pwa-512x512.png');
const icon192 = path.join(rootDir, 'public/pwa-192x192.png');

if (fs.existsSync(icon512)) {
  const xxxhdpi = path.join(androidResDir, 'mipmap-xxxhdpi');
  fs.mkdirSync(xxxhdpi, { recursive: true });
  fs.copyFileSync(icon512, path.join(xxxhdpi, 'ic_launcher.png'));
}

if (fs.existsSync(icon192)) {
  const xhdpi = path.join(androidResDir, 'mipmap-xhdpi');
  fs.mkdirSync(xhdpi, { recursive: true });
  fs.copyFileSync(icon192, path.join(xhdpi, 'ic_launcher.png'));
}

console.log('[prepare-native] Done! Ready for Electron (.EXE) and Android Gradle (.APK).');
