# Coceski TERCA MIDI

MIDI harmonizer for **Korg Pa5X**, **Kontakt 8 / loopMIDI**, USB MIDI keyboards, and Android USB OTG MIDI.

---

## Како да го ставиш проектот на GitHub и да добиеш `.EXE` и `.APK`

### 1. Стави го проектот на GitHub
Отвори терминал (Command Prompt / PowerShell / Git Bash) во папката на проектот и изврши:

```bash
git init
git add .
git commit -m "Coceski TERCA MIDI initial release"
git branch -M main
git remote add origin https://github.com/TVOJOT-USER/coceski-terca-midi.git
git push -u origin main
```

### 2. Преземи ги готовите `.EXE` и `.APK` од GitHub (автоматски)
1. Отвори го твојот репозиториум на GitHub.
2. Кликни на табот **Actions**.
3. Избери го последниот run **Build Windows .EXE & Android .APK** (можеш да го пуштиш и рачно преку **Run workflow**).
4. На дното под **Artifacts** преземи:
   - **`Coceski-TERCA-MIDI-Windows-EXE`** → содржи Setup `.exe` и Portable `.exe` за Windows
   - **`Coceski-TERCA-MIDI-Android-APK`** → содржи `Coceski-TERCA-MIDI.apk` за Android

*(Бонус: ако направиш git tag напр. `git tag v1.0.0 && git push origin v1.0.0`, GitHub автоматски ќе ги закачи `.exe` и `.apk` во **Releases**.)*

---

## Локално билдање на Windows (без GitHub)
- **Windows `.EXE`**: кликни двапати на `build-windows-exe.bat` (бара Node.js) → фајловите се во `release/windows/`
- **Android `.APK`**: кликни двапати на `build-android-apk.bat` или отвори го фолдерот `android/` во Android Studio → **Build → Build APK(s)**
