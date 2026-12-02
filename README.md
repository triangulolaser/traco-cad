<p align="center"><img src="src-tauri/icons/icon.svg" alt="Traço CAD" width="128"></p>

<h1 align="center">Traço CAD</h1>

A lightweight 2D CAD for technical drawing and DWG/DXF interchange, written in plain
JavaScript and HTML5 Canvas and shipped as a native desktop app with [Tauri](https://tauri.app)
for Windows, macOS and Linux.

Built and used in production by **[Triângulo Laser](https://trls.com.br)**, a laser cutting and
sheet-metal bending shop in Araguari, Brazil. It is the CAD our team uses every day to prepare
the drawings that go to the machines.

![Traço CAD, dark theme, with a hole selected](docs/images/traco-dark.png)

| Field | Value |
| --- | --- |
| **Package / Version** | `traco-cad-desktop` (`0.3.93` in [package.json](package.json)) |
| **Stack** | Plain ES6 JavaScript, HTML5 Canvas / WebGL, Vite `^6.2`, Tauri `~2.11` (Rust) |
| **Platforms** | Windows, macOS (Apple Silicon & Intel), Linux (plus web dev mode) |
| **Test Suite** | `node --test tests/*.test.js` |
| **License** | [GNU AGPL-3.0](LICENSE) (commercial licensing available) |

## Features

- **2D drafting**: line, polyline, circle and arc (including 2- and 3-point, tangent and the
  start/center/end variants), rectangle, ellipse, spline, hatch, text and blocks.
- **Editing**: move, copy, rotate, mirror, scale, offset, trim and extend, fillet and chamfer,
  array, explode, stretch, lengthen, divide and measure, polyline editing, with grips and
  per-entity properties.
- **Precision**: object snaps (endpoint, midpoint, center, quadrant, intersection,
  perpendicular, tangent, nearest), ortho mode, polar tracking, dynamic input and a command line
  with the usual commands and aliases.
- **Dimensions**: linear, aligned, angular, radius, diameter, baseline and continue, with
  per-layer style and scale.
- **Layers**: color, linetype and lineweight, hide and lock.
- **Files**: opens and saves **DXF** and **DWG** natively (no external converter), imports
  **SVG**, vector **PDF** and **QElectroTech** projects and elements, shows the preview stored in
  **CorelDRAW (CDR)** files, and prints. DWG versions R12, R13, R14, 2000, 2004, 2007, 2010,
  2013 and 2018 open; DWG and DXF are saved in the 2000 format, which every AutoCAD since 2000
  reads. Reading and writing DWG is checked automatically against the ODA engine on 72 real
  drawings, 8 per version.
- **Desktop app**: tabs, recovery of open work, file associations and signed automatic updates.

> [!NOTE]
> Traço is **2D CAD only**: no nesting, CAM or machine post-processing. The interface is available in English, Spanish and Portuguese, following the system language or the selector next to the theme button. Commands use their usual English names (`LINE`, `CIRCLE`, `TRIM`, `OFFSET`…), and Portuguese aliases also work.

![Traço CAD, light theme](docs/images/traco-light.png)

The drawing in the screenshots is [`examples/sheet-bracket.dxf`](examples/sheet-bracket.dxf).

## Download

Official installers for Windows, macOS (Apple Silicon and Intel) and Linux:
**[trls.com.br/traco](https://trls.com.br/traco)**. Installed copies update themselves.

## Build from source

Requires Node.js 20+ and, for the desktop app, [Rust and the Tauri prerequisites](https://tauri.app/start/prerequisites/).

```bash
npm ci
npm test              # engine tests (node --test)
npm run dev           # web version at http://localhost:5173
npm run build         # production web bundle (vite build)
npm run tauri dev     # desktop app in development mode
npm run tauri build   # installer for the current OS
```

> [!IMPORTANT]
> Builds made from source check for updates at the same address as the official installers. To produce signed update packages of your own, use your own `tauri signer` key and turn on `createUpdaterArtifacts` in [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json).

## Architecture

```mermaid
flowchart LR
    UI["Interface (src/cad.js: Ribbon, Panels, Tabs, Properties)"] --> Engine["CAD Engine (src/cad/: Document, Geometry, Commands, Snaps)"]
    Engine --> Render["Canvas / WebGL Renderer (renderer.js, renderer-webgl.js)"]
    Engine --> IO["Native File I/O (DXF, DWG, SVG, PDF, QET, CDR)"]
    UI --> Bridge["Desktop Bridge and Updater (src/main.js, src/updater.js)"]
    Bridge --> Tauri["Tauri / Rust Shell (src-tauri/: File Ops, Fonts, Updates)"]
```

## Layout

| Path | Contents |
| --- | --- |
| [src/cad/](src/cad/) | Engine: document, geometry, commands, snaps, rendering and file formats |
| [src/cad.js](src/cad.js) | Interface: ribbon, panels, tabs and properties |
| [src/main.js](src/main.js), [src/updater.js](src/updater.js) | Desktop bridge and automatic updates |
| [src-tauri/](src-tauri/) | Native app (Rust/Tauri) |
| [tests/](tests/) | Engine and interface tests (`node --test`) |
| [examples/](examples/) | Sample drawings (`sheet-bracket.dxf`) |
| [AGENTS.md](AGENTS.md) | Rules for contributors and coding agents |
| [glossary.md](glossary.md) | Project glossary |

## License

© 2026 Triângulo Laser Corte e Dobra Ltda. Open source under the **[GNU AGPL-3.0](LICENSE)**.
To use Traço in closed-source products, embedded in equipment, or offered as a service without
publishing your changes, contact us about a commercial license:
[contato@trls.com.br](mailto:contato@trls.com.br).

Contributions are welcome under the [Contributor License Agreement](CLA.md), which keeps dual
licensing possible. Read [AGENTS.md](AGENTS.md) before changing the code.

---

*Em português*: o Traço é um CAD 2D leve, de código aberto, desenvolvido e usado pela
Triângulo Laser, com interface em português, inglês e espanhol. Instaladores em
[trls.com.br/traco](https://trls.com.br/traco).
