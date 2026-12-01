import { RUN_SPEED, WALK_SPEED } from './Human';
import { surfaceAt } from '../world/terrain';
// Capsule character controller against the BVH collision world. Kept independent of input
// and rendering so vehicles/climbing can be swapped in later without touching the rest.
import * as THREE from 'three';
import type { CollisionWorld } from '../physics/CollisionWorld';

export interface MoveIntent {
  /** desired horizontal direction in world space (unit or zero) */
  dir: THREE.Vector3;
  amount: number; // 0..1 analog
  sprint: boolean;
  jump: boolean;
  /** raw stick / keys: forward-back and left-right (for the bike) */
  fwd: number;
  side: number;
}

export class Controller {
  readonly position = new THREE.Vector3(); // feet
  readonly velocity = new THREE.Vector3();
  onGround = true;
  radius = 0.35;
  height = 1.8;
  // the motion-capture clips' own speeds (a brisk walk, an easy run), so feet stay planted
  walkSpeed = WALK_SPEED;
  sprintSpeed = RUN_SPEED * 1.08;
  /** on a scooter: top speed (m/s), current speed along the heading, steering (rad, + = left) */
  riding = false;
  bikeTop = 12;
  bikeV = 0;
  steer = 0;
  /**
   * Flying (Y): you hold a height above the ground (25 m to start, above the trees) that rise (+1 up / -1 down,
   * from Space/E and Q) changes, 1.5 to 150 m. Walls and roofs still stop you.
   */
  flying = false;
  flyHeight = 25;
  flyRise = 0;
  flySpeed = 12;
  flyFast = 30;
  jumpSpeed = 7.2;
  gravity = -24;
  facing = 0; // yaw radians, character model faces this way
  private seg = new THREE.Line3();
  private horiz = new THREE.Vector3();
  private coyote = 0;

  constructor(private world: CollisionWorld) {}

  teleport(x: number, y: number, z: number): void {
    this.position.set(x, y, z);
    this.velocity.set(0, 0, 0);
    this.bikeV = 0;
  }

  get speed(): number {
    return Math.hypot(this.velocity.x, this.velocity.z);
  }

  update(dt: number, intent: MoveIntent): void {
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) this.step(h, intent, i === 0);
  }

  /**
   * Riding: W is the throttle, S the brake and then reverse, both pulling hard right up to 12 m/s
   * either way. A/D steer, sharp: about a 1.3 m turning circle at walking pace, 10 m at full speed,
   * and you can turn on the spot. Off the throttle you roll on and slowly slow down.
   */
  private bikeStep(dt: number, intent: MoveIntent): void {
    const v = this.bikeV;
    const u = intent.fwd;
    let a: number;
    if (Math.abs(u) > 0.05) {
      if (v * u < 0 && Math.abs(v) > 0.2) a = u * 13; // pushing against the way you're going: brake hard
      else a = u * 8.5 * Math.max(0, 1 - (Math.abs(v) / this.bikeTop) ** 6); // throttle, forward or back
    } else a = -(0.08 * v + 0.12 * Math.sign(v)); // coasting
    this.bikeV = Math.max(-this.bikeTop, Math.min(this.bikeTop, v + a * dt));
    // braking stops you at zero for a moment instead of bouncing straight past it
    if (v * u < 0 && Math.abs(v) > 0.2 && v * this.bikeV < 0) this.bikeV = 0;
    if (Math.abs(u) < 0.05 && Math.abs(this.bikeV) < 0.15) this.bikeV = 0;
    // steering: turning circle at least ~1.3 m, sideways grip up to ~1.4 g, at most ~3 rad/s
    const sv = Math.abs(this.bikeV);
    const maxRate = Math.min(sv / 1.3, 14 / Math.max(sv, 0.1), 3.0);
    const rate = sv < 0.3 ? 1.8 : Math.max(1.2, maxRate);
    const yawRate = -intent.side * rate * Math.sign(this.bikeV || 1);
    this.facing += yawRate * dt;
    this.steer = sv > 0.3 ? Math.max(-0.7, Math.min(0.7, Math.atan((yawRate * 1.05) / Math.max(sv, 0.5)))) : -intent.side * 0.6;
    this.horiz.set(Math.sin(this.facing), 0, Math.cos(this.facing)).multiplyScalar(this.bikeV);
    this.velocity.x = this.horiz.x;
    this.velocity.z = this.horiz.z;
  }

  private step(dt: number, intent: MoveIntent, first: boolean): void {
    if (this.riding) this.bikeStep(dt, intent);
    else {
      const target = (this.flying ? (intent.sprint ? this.flyFast : this.flySpeed) : intent.sprint ? this.sprintSpeed : this.walkSpeed) * intent.amount;
      this.horiz.copy(intent.dir).multiplyScalar(target);
      const accel = this.flying ? 2.2 : this.onGround ? 8 : 3.5;
      const k = 1 - Math.exp(-accel * dt);
      this.velocity.x += (this.horiz.x - this.velocity.x) * k;
      this.velocity.z += (this.horiz.z - this.velocity.z) * k;
    }

    if (this.onGround) this.coyote = 0.12;
    else this.coyote -= dt;
    if (this.flying) {
      // ease toward the held height; the ground under you (not roofs) sets it
      this.flyHeight = Math.max(1.5, Math.min(150, this.flyHeight + this.flyRise * 9 * dt));
      const want = surfaceAt(this.position.x, this.position.z) + this.flyHeight;
      const vy = Math.max(-14, Math.min(14, (want - this.position.y) * 2.2));
      this.velocity.y += (vy - this.velocity.y) * (1 - Math.exp(-5 * dt));
    } else {
      if (first && intent.jump && this.coyote > 0 && !this.riding) {
        this.velocity.y = this.jumpSpeed;
        this.onGround = false;
        this.coyote = 0;
      }
      this.velocity.y += this.gravity * dt;
    }
    this.position.addScaledVector(this.velocity, dt);

    // capsule from feet+r to head-r
    this.seg.start.set(this.position.x, this.position.y + this.radius, this.position.z);
    this.seg.end.set(this.position.x, this.position.y + this.height - this.radius, this.position.z);
    const before = this.seg.start.clone();
    this.world.resolveCapsule(this.seg, this.radius);
    const delta = this.seg.start.clone().sub(before);
    this.position.add(delta);

    let grounded = false;
    if (delta.lengthSq() > 1e-10) {
      const n = delta.clone().normalize();
      if (n.y > 0.55) {
        grounded = true;
        if (this.velocity.y < 0) this.velocity.y = 0;
      } else {
        // slide along the surface (riding, running into a wall takes the speed off)
        this.velocity.addScaledVector(n, -Math.min(0, n.dot(this.velocity)));
        if (this.riding && Math.abs(n.y) < 0.5) {
          const hd = Math.abs(n.x * Math.sin(this.facing) + n.z * Math.cos(this.facing));
          this.bikeV *= 1 - Math.min(1, hd * 1.2);
        }
        if (n.y < -0.5 && this.velocity.y > 0) this.velocity.y = 0; // bonk head
      }
    }
    // the ground (terrain, or a bridge deck)
    const gy = surfaceAt(this.position.x, this.position.z, this.position.y + 0.05);
    if (this.position.y <= gy) {
      this.position.y = gy;
      if (this.velocity.y < 0) this.velocity.y = 0;
      grounded = true;
    }
    // small step-down so we stick to ramps instead of bouncing off them
    if (!this.flying && !grounded && this.onGround && this.velocity.y <= 0 && this.position.y > gy) {
      const below = Math.max(gy, this.world.groundBelow(this.position.x, this.position.y + 0.3, this.position.z));
      if (this.position.y - below < 0.35) {
        this.position.y = below;
        grounded = true;
      }
    }
    this.onGround = grounded;

    // invisible walls
    this.world.clampToBoundary(this.position, this.radius + 0.2);

    if (!this.riding && this.horiz.lengthSq() > 0.01) {
      const want = Math.atan2(this.horiz.x, this.horiz.z);
      let d = want - this.facing;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      // people turn quickly but not instantly: ~1/9 s time constant, at most ~7 rad/s
      const turn = d * (1 - Math.exp(-9 * dt));
      this.facing += Math.max(-7 * dt, Math.min(7 * dt, turn));
    }
  }
}
