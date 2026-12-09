# Jelly Lab

**[Play in your browser · 在线体验](https://averyjenner.github.io/jelly-lab/)**　·　[Source code · 原工程源码](./src/)　·　[Download ZIP · 下载工程](https://github.com/AveryJenner/jelly-lab/archive/refs/heads/main.zip)

Pull a dolphin’s fin, curl an octopus’s arms, or feed the orca. Six soft bodies run in real time in a WebGPU browser.

拖一拖海豚的鳍，看它松手后回弹。切换到虎鲸，点 **Feed**，再把小鱼拖到它嘴边。请使用支持 WebGPU 的浏览器。

<table>
  <tr>
    <td align="center" width="33%"><a href="./assets/previews/dolphin.jpg"><img src="./assets/previews/dolphin.jpg" alt="Translucent blue dolphin with a white belly"></a><br><strong>Dolphin · 海豚</strong><br>Kick tail · 摆尾</td>
    <td align="center" width="33%"><a href="./assets/previews/octopus.jpg"><img src="./assets/previews/octopus.jpg" alt="Peach octopus with curled arms and pale suckers"></a><br><strong>Octopus · 章鱼</strong><br>Curl arms · 卷起腕足</td>
    <td align="center" width="33%"><a href="./assets/previews/orca.jpg"><img src="./assets/previews/orca.jpg" alt="Glossy black and white orca"></a><br><strong>Orca · 虎鲸</strong><br>Feed · 喂食</td>
  </tr>
  <tr>
    <td align="center"><a href="./assets/previews/dessert.jpg"><img src="./assets/previews/dessert.jpg" alt="Fluted pink jelly dessert"></a><br><strong>Dessert · 果冻</strong><br>Squish · 挤压</td>
    <td align="center"><a href="./assets/previews/dumbo.jpg"><img src="./assets/previews/dumbo.jpg" alt="Yellow dumbo octopus with a cream-colored rim"></a><br><strong>Dumbo · 烟灰蛸</strong><br>Hiccup · 打嗝</td>
    <td align="center"><a href="./assets/previews/nudi.jpg?v=10.4"><img src="./assets/previews/nudi.jpg?v=10.4" alt="Matte lavender nudibranch with golden gills and a translucent, wavy edge"></a><br><strong>Nudibranch · 海蛞蝓</strong><br>Ripple · 波动</td>
  </tr>
</table>

## Controls · 操作

| Input · 输入 | Result · 效果 |
| --- | --- |
| Drag a model · 拖动模型 | Stretch it and release to let it spring back · 拉伸后松手回弹 |
| Scroll while holding the model · 抓住模型时滚动滚轮 | Twist the part you’re holding · 扭转抓取部位 |
| Drag the background · 拖动背景 | Orbit the camera · 旋转视角 |
| Scroll or right-drag · 滚动滚轮或按住右键拖动 | Zoom or pan · 缩放或平移视角 |

Try **¼ speed** with **Show mesh** to see how the surface deforms. **Reset** restores the current model.

勾选 **¼ speed** 和 **Show mesh**，可以慢放观察网格形变。点击 **Reset** 重置当前模型。

## Source code · 原工程源码

[**`src/`**](./src/) contains the JavaScript and WGSL source used by the live demo. [`index.html`](./index.html) loads [`src/main.js`](./src/main.js) directly.

线上演示直接运行 [`src/`](./src/) 下的源码。想改模型，从 [`dolphin.js`](./src/models/dolphin.js) 开始。想看果冻的透光效果，从 [`jelly.wgsl`](./src/shaders/jelly.wgsl) 开始。

| Path · 路径 | What’s inside · 内容 |
| --- | --- |
| [`src/models/`](./src/models/) | Shapes, palettes and actions · 六款模型的造型、配色和动作 |
| [`src/geometry/`](./src/geometry/) | Signed distance fields, surface extraction and tetrahedral meshes · 距离场、表面提取与四面体网格 |
| [`src/physics/`](./src/physics/) | XPBD solver, collisions and grabbing in a Web Worker · 软体求解、碰撞与抓取 |
| [`src/renderer.js`](./src/renderer.js) · [`src/shaders/`](./src/shaders/) | WebGPU rendering, GPU skinning and Beer–Lambert absorption · 渲染流程、GPU 蒙皮与体积吸收 |
| [`src/interaction.js`](./src/interaction.js) · [`src/ui.js`](./src/ui.js) | Pointer gestures and controls · 鼠标、触控与参数面板 |
| [`assets/previews/`](./assets/previews/) | Gallery images captured from the renderer · 本页使用的实机渲染截图 |

## Run locally · 本地运行

[Download the project](https://github.com/AveryJenner/jelly-lab/archive/refs/heads/main.zip) and extract it. In the folder containing `index.html`, start a local server with Python 3.

下载并解压工程，在 `index.html` 所在目录运行以下命令，然后打开 [http://localhost:8080/](http://localhost:8080/)。

```sh
python -m http.server 8080 --bind 127.0.0.1
```

Open [localhost:8080](http://localhost:8080/) in a WebGPU browser. The local server lets the browser load the JavaScript modules, physics worker and shader files.

请通过本地网址访问，让浏览器加载 JavaScript 模块、物理线程和着色器文件。
