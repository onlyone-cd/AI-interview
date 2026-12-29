# 面试官素材与依赖

public/host.webp 和 public/room.webp 来自 [Automatron 在 Pixabay 发布的 AI 生成人像](https://pixabay.com/photos/portrait-woman-female-smiling-10131371/)。本项目对人像做了抠图、背景修补和模糊，并转为 WebP。使用时遵循 [Pixabay 内容许可](https://pixabay.com/service/license-summary/)，仅作为应用界面的一部分使用，不单独分发或销售原素材，不暗示人物代言。面试官姓名为虚构。

public/vendor/three.js 由 three@0.180.0 构建，随附 three-LICENSE.txt。可在独立目录安装 three@0.180.0 和 esbuild@0.25.12，将以下内容保存为 export.js 后运行 `npx esbuild export.js --bundle --minify --format=esm --outfile=three.js`。

```js
export { WebGLRenderer, Scene, OrthographicCamera, Group, DirectionalLight, HemisphereLight, Vector3, CatmullRomCurve3, Color, Mesh, SphereGeometry, MeshStandardMaterial, MeshBasicMaterial, DoubleSide, BufferGeometry, Float32BufferAttribute, CanvasTexture, SRGBColorSpace, LinearFilter, TubeGeometry } from "three";
```

面试官保留头部姿态和眨眼。播报音量仅用于界面反馈，不驱动嘴部或牙齿。替换人像时需重新校准眼部坐标。
