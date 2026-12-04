# 用 Three.js 做了一个小米 SU7 驾驶 Demo

这个项目最早是一个小米 SU7 的 3D 展示页。后来想给车换个场景，就做了一条绕过岬角灯塔的海岸公路。有了路，也顺手加上了驾驶、巡航和单圈计时，还做了一个能看见内饰的驾驶舱视角。

![日落时的海岸公路，海湾蓝 SU7 停在岬角灯塔前的弯道上](images/su7-drive/coast-sunset.jpg)

打开页面后可以按 `W` 起步、`A` / `D` 转向，长按 `S` 刹停再倒车，按 `C` 切换视角。手机上可以直接用屏幕底部的方向和踏板按钮。 [在线体验](https://yechuanjie.top/xiaomi-su7/) · [GitHub 源码](https://github.com/Yechuanjie/xiaomi-su7)

把展示页改成驾驶体验后，一个问题贯穿了整个项目。道路、车辆、小地图和镜头都要知道车开到了哪里，如果它们各自计算位置，改动路线就容易牵连好几套逻辑。我把公路抽成了一条共享曲线，让各个模块按同一套规则取位置。

## 一条闭合曲线如何生成公路

公路中心线用闭合的 `CatmullRomCurve3` 描述。`CoastRoute` 先沿曲线近似等距采样，再提供 `at(distance, frame, lateral)`。给它一段沿路线的距离，就能拿到当前位置 `point`、前向 `forward` 和右向 `right`。`lateral` 是相对中心线的横向偏移，正负值对应道路两侧。

有了这个接口，只要在每个采样点往左右各推一段距离，就能构造出公路的横截面。把相邻截面连成三角形，再给它们添加 UV，就得到一段可以贴沥青纹理的 `BufferGeometry`。路肩、标线和护栏也沿这条曲线生成，区别在于各自的横向偏移和高度。

```ts
// 简化自 roadway.ts。每一行顶点对应公路的一个横截面。
route.at(distance, frame)

for (const [offset, height] of profile) {
  vertices.push(
    frame.point.x + frame.right.x * offset,
    frame.point.y + height,
    frame.point.z + frame.right.z * offset
  )
  uvs.push((offset + ROAD_HALF_WIDTH) / 3.6, distance / 3.6)
}
```

小地图直接用同一批路线采样点在 Canvas 上画线。车标也走 `route.at()`，把取到的位置和前向投影到二维画布。修改弯道后，路面、车的位置和小地图会一起变化。 [路线采样](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/route.ts#L80) · [道路网格](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/roadway.ts#L4) · [小地图](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/components/CoastMap.vue#L54)

## 用三个数描述车辆运动

`Driving` 维护三个核心状态。`distance` 是沿环线的累计位置，`lateral` 是横向偏移，`speed` 是带符号的速度，单位是米每秒。每帧根据踏板、转向和 `delta` 更新这几个值，再由 `CoastScene` 采样路线，把新的位置和朝向交给车模。轮子的旋转量也来自本帧位移，按「速度 × 时间 ÷ 车轮半径」计算。

这里有两个容易踩坑的地方。

- **刹车和倒车共用一个键。** 当前速度与请求方向相反时，先将速度减到零。继续按住 `S`，后续帧才产生负速度。与其他车辆横向距离足够近时，再用行驶方向上的剩余间距限制本帧位移，因此前方被挡住时仍可以向后退。
- **环线渲染需要取模，单圈计时需要累计位移。** `route.at()` 会把距离折回一圈，跨过起点时坐标能连续衔接。计时逻辑保留带符号的累计距离，按四分之一圈记录进度，走完一圈时按最后一帧实际跨过终点的比例结算时间。倒车经过起点时，取模得到的位置在环线末端，累计位移却仍然准确反映行驶进度。

键盘和触屏最后都会归到同一组 `DriveControl`。例如油门只要还有任一输入来源按住，就保持激活。渲染循环每帧更新 Three.js 场景，约每 `80 ms` 向 Vue 回传一次驾驶状态快照，用来更新仪表、小地图和计时，最佳成绩写进 `localStorage`。 [驾驶逻辑](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/driving.ts#L71) · [输入处理](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/App.vue#L381) · [状态回传](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/coastScene.ts#L478)

## 车头镜头为什么会穿进挡风玻璃

跟车镜头需要一点滞后，转向时画面才不会跟着车身突然摆动。我让相机位置和注视点按 `1 - Math.exp(-delta * 8.5)` 做插值。把同样的平滑用到车头镜头，就出现了一个问题：车身已经更新到新位置，相机还在追，急转时镜头可能退进挡风玻璃。

车头和驾驶舱现在都使用车身局部坐标。每一帧先更新车模，再把眼睛位置和注视点转换为世界坐标。这样即使车身有俯仰或侧倾，镜头仍然固定在车上的同一位置。

```ts
// 摘自 CoastScene.updateVehicleCamera
const vehicle = this.player.object
vehicle.localToWorld(this.cameraTarget.copy(target))
vehicle.localToWorld(this.camera.position.copy(eye))
this.camera.up.set(0, 1, 0).applyQuaternion(vehicle.quaternion)
this.camera.lookAt(this.cameraTarget)
```

驾驶舱拖动时，指针的横纵位移分别转换成车身局部的偏航角和俯仰角，再由这两个角度构造注视方向。驾驶舱还用了更近的裁剪面，避免靠近眼点的内饰被截掉。车漆材质在该视角切到双面渲染，让原本从外侧看的面也能从车内看到。 [相机坐标变换](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/coastScene.ts#L308) · [驾驶舱材质](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/vehicle.ts#L80)

![驾驶舱第一人称视角，可以同时看到方向盘、后视镜和前方弯道](images/su7-drive/cockpit.jpg)

## 车模下载完之后，首帧还要等什么

SU7 模型由 glTF 文件、外置的几何数据和 WebP 贴图组成。模型用了 `EXT_meshopt_compression`，加载时要给 `GLTFLoader` 注册 `MeshoptDecoder`。项目在 HTML 里预加载几何数据文件，使浏览器可以在应用代码初始化之前开始请求它。

首屏并行加载车模、棕榈树、道路贴图和默认的日落 HDR。切到日间或夜间时才请求对应 HDR。同一套天空资源复用 Promise，连续切换时用请求序号确保只有最后一次选择能应用到场景。

![同一段海岸公路切到夜间后，路灯、灯塔和车灯亮起](images/su7-drive/coast-night.jpg)

下载和解码结束后，主线程还要生成地形、初始化场景并提交首帧。页面可见时，这段同步工作会等两个 `requestAnimationFrame`，给浏览器留出机会先画出「正在准备 3D 场景」的提示。我把这几个阶段记到了浏览器的 Performance 面板里。

| 指标 | 记录的阶段 |
| --- | --- |
| `su7:model-load` | 车模与关联贴图加载完成 |
| `su7:scene-setup` | 场景初始化到首次调用渲染完成 |
| `su7:scene-ready` | 资源加载开始到首帧提交 |

有了这些标记，遇到加载慢时，可以先区分时间是花在模型加载上，还是花在场景初始化上，再决定优化哪一段。 [模型加载](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/utils/resource.ts#L11) · [首帧初始化](https://github.com/Yechuanjie/xiaomi-su7/blob/187d362cc99a200c00ececf2a36b610cd669c18e/src/drive/coastScene.ts#L126)

## 本地运行与素材来源

克隆仓库后，在项目目录运行 `yarn` 和 `yarn dev`，打开终端给出的地址。页面路径是 `/xiaomi-su7/`，运行需要浏览器支持 WebGL 2。

车模由 Sketchfab 用户 `s1657270997` 发布，采用 CC BY 4.0 许可。项目使用 alphardex 的 `su7-replica` 中经过 Meshopt 压缩并配有 WebP 贴图的版本。天空和地表贴图来自 Poly Haven，棕榈树模型由 Next Spring 发布。 [原始车模](https://sketchfab.com/3d-models/su7-7296a91633d74c6eb113010e2ed75eda) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) · [车模上游资源](https://github.com/alphardex/su7-replica/tree/master/public/mesh) · [完整素材清单](https://github.com/Yechuanjie/xiaomi-su7#素材来源)

如果你也在做 Three.js 驾驶场景，欢迎来仓库交流。想先上手的话，可以切到驾驶舱，过完灯塔附近的弯道，再切一次日夜看看车漆和海面的变化。 [在线体验](https://yechuanjie.top/xiaomi-su7/) · [GitHub 仓库](https://github.com/Yechuanjie/xiaomi-su7)
