import { MathUtils } from 'three'
import { CoastRoute, DRIVING_LANE, ROAD_HALF_WIDTH, START_DISTANCE } from './route'

export const LAP_CHECKPOINTS = 4
export const MAX_SPEED_KPH = 185
const MAX_REVERSE_SPEED_KPH = 24
const WHEELBASE = 3.05
const MAX_STEERING_ANGLE = 0.44
const MAX_LATERAL_ACCELERATION = 7
const MAX_HEADING_OFFSET = 0.42
const MANUAL_STEERING_GAIN = 1.08
const LATERAL_LIMIT = ROAD_HALF_WIDTH - 1
export const TRAFFIC_CLEARANCE = 5.6
export const TRAFFIC_LATERAL_CLEARANCE = 1.94
export type CameraMode = 'orbit' | 'chase' | 'hood' | 'cockpit'
export type DriveMode = 'free' | 'lap'
export type DriveControl = 'accelerate' | 'reverse' | 'brake' | 'left' | 'right'

export interface DriveSnapshot {
  distance: number
  lateral: number
  heading: number
  speed: number
  elapsed: number
  checkpoints: number
  lapComplete: boolean
  braking: boolean
}

export class Driving {
  readonly state: DriveSnapshot = {
    distance: START_DISTANCE,
    lateral: DRIVING_LANE,
    heading: 0,
    speed: 0,
    elapsed: 0,
    checkpoints: 0,
    lapComplete: false,
    braking: false
  }
  readonly input = new Set<DriveControl>()
  mode: DriveMode = 'free'
  cruising = false
  paused = false
  private steeringAngle = 0

  constructor(private readonly route: CoastRoute) {}

  reset(mode: DriveMode = this.mode): void {
    this.mode = mode
    this.cruising = false
    this.paused = false
    this.steeringAngle = 0
    this.input.clear()
    this.state.distance = START_DISTANCE
    this.state.lateral = DRIVING_LANE
    this.state.heading = 0
    this.state.speed = 0
    this.state.elapsed = 0
    this.state.checkpoints = 0
    this.state.lapComplete = false
    this.state.braking = false
  }

  start(): void {
    this.paused = false
    if (this.mode === 'lap' && this.state.lapComplete) this.reset()
    if (this.state.speed >= 0 && this.state.speed < 0.1) this.state.speed = 8
  }

  setControl(control: DriveControl, pressed: boolean): void {
    if (pressed) {
      this.input.add(control)
      if (control === 'accelerate' || control === 'reverse' || control === 'brake') this.cruising = false
    } else {
      this.input.delete(control)
    }
  }

  update(delta: number, trafficAhead: number, trafficBehind: number): void {
    if (this.paused) return

    const state = this.state
    const steering = Number(this.input.has('right')) - Number(this.input.has('left'))
    const accelerate = this.input.has('accelerate')
    const reverse = this.input.has('reverse')
    const pedal = Number(accelerate) - Number(reverse)
    const previousSpeed = state.speed
    const direction = Math.sign(previousSpeed)
    const requestedDirection = this.cruising ? 1 : pedal || direction
    const brake = this.input.has('brake') || (accelerate && reverse) || requestedDirection * direction < 0
    const shoulder = Math.abs(state.lateral) > ROAD_HALF_WIDTH - 1.4

    const speed = Math.abs(previousSpeed)
    if (brake) {
      state.speed = direction * Math.max(0, speed - 10.6 * delta)
    } else {
      const reversing = requestedDirection < 0
      const speedLimit = (reversing ? MAX_REVERSE_SPEED_KPH : MAX_SPEED_KPH) / 3.6
      const resistance = shoulder ? 3.7 : 0.35 + speed * 0.022
      let driveForce = 0
      if (this.cruising) {
        const cruiseSpeed = MathUtils.clamp((trafficAhead - TRAFFIC_CLEARANCE) * 0.8, 0, 21)
        driveForce = MathUtils.clamp((cruiseSpeed - speed) * 1.2, -6, 5)
      } else if (pedal !== 0) {
        const acceleration = reversing ? 5.2 : 6.9
        driveForce = acceleration * (1 - speed / (speedLimit + 12))
      }
      state.speed = requestedDirection * MathUtils.clamp(speed + (driveForce - resistance) * delta, 0, speedLimit)
    }
    state.braking = brake || (this.cruising && state.speed < previousSpeed - 0.04)

    const requestedTravel = state.speed * delta
    const gap = requestedTravel < 0 ? trafficBehind : trafficAhead
    const travel = Math.sign(requestedTravel) * Math.min(Math.abs(requestedTravel), Math.max(0, gap - TRAFFIC_CLEARANCE))
    if (delta > 0 && travel !== requestedTravel) {
      state.speed = travel / delta
      state.braking = true
    }

    const motionHeading = this.updateHeading(steering, state.speed, travel, delta)
    state.lateral = MathUtils.clamp(state.lateral + travel * Math.sin(motionHeading), -LATERAL_LIMIT, LATERAL_LIMIT)
    const step = travel * Math.cos(motionHeading)

    // 计时使用沿环线的有向位移，渲染时再取模。
    const travelled = state.distance - START_DISTANCE
    const next = travelled + step
    if (this.mode === 'lap' && !state.lapComplete && (state.elapsed > 0 || step !== 0)) {
      const checkpoints = Math.min(LAP_CHECKPOINTS, Math.floor(next / this.route.length * LAP_CHECKPOINTS))
      state.checkpoints = Math.max(state.checkpoints, checkpoints)
      state.lapComplete = next >= this.route.length
      state.elapsed += state.lapComplete ? delta * (this.route.length - travelled) / step : delta
    }
    state.distance = START_DISTANCE + next
  }

  private updateHeading(steering: number, speed: number, travel: number, delta: number): number {
    const state = this.state
    const manual = steering !== 0
    const input = steering || (this.cruising ? MathUtils.clamp((DRIVING_LANE - state.lateral) * 0.42, -1, 1) : 0)
    const gain = manual ? MANUAL_STEERING_GAIN : 1
    const steeringLimit = Math.min(
      MAX_STEERING_ANGLE,
      Math.atan(WHEELBASE * MAX_LATERAL_ACCELERATION / (speed * speed + 36))
    )
    const steeringResponse = manual ? 6.3 : input === 0 ? 7 : 5
    this.steeringAngle = MathUtils.damp(this.steeringAngle, input * steeringLimit * gain, steeringResponse, delta)

    // 将转向曲率叠加到公路线形，松开方向键后逐渐回到道路切线。
    const alignment = 1.8 / (Math.abs(speed) + 4)
    const curvature = Math.tan(this.steeringAngle) / WHEELBASE
    const room = LATERAL_LIMIT - state.lateral * Math.sign(curvature)
    const headingLimit = MAX_HEADING_OFFSET * gain
    const targetHeading = MathUtils.clamp(curvature * Math.sign(travel) / alignment, -headingLimit, headingLimit)
    const previousHeading = state.heading
    state.heading = MathUtils.damp(previousHeading, targetHeading * MathUtils.smoothstep(room, 0, 1.8), alignment, Math.abs(travel))
    return (previousHeading + state.heading) / 2
  }
}
