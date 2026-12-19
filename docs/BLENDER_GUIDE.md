# Making avatars and maps in Blender for HangoutVR

This guide covers making your own **avatar** (your character) or **map** (the world everyone walks around in)
in Blender 3.x or 4.x, exporting it as a `.glb` file, and uploading it in the game.

Short version:

1. 1 Blender unit = 1 meter. Avatars are about 1.7 m tall, with the origin at the feet.
2. The character faces the **Front** view (it looks toward you when you press `Numpad 1`, which is Blender's **-Y** axis).
3. Select everything and press **Ctrl+A → All Transforms**.
4. Give it a mouth (a shape key named `mouthOpen`, a bone named `jaw`, or an object named `Mouth`).
5. **File → Export → glTF 2.0**, format **glTF Binary (.glb)**, with compression **off**.
6. In the game: **Upload** panel → pick the file → **Avatar** or **Map** → upload → **Use**.

---

## 1. Scale and origin

- Blender's default unit is the meter. Keep it that way (Scene Properties → Units → Unit Scale **1.0**).
- **Avatars:** model them around **1.7 m** tall. The game resizes every avatar to 1.7 m anyway (so a 3 m tall robot
  will shrink to 1.7 m), but starting near the right size keeps your proportions predictable.
  Put the feet on the ground (Z = 0) and the character centered on the origin. The game also re-centers it.
- **Maps:** are used **as-is, with no rescaling**. A 1 m cube in Blender is a 1 m cube in the game. A player is
  about 1.7 m tall and about 0.6 m wide, so doorways should be at least 1 m wide and 2.2 m tall.

## 2. Facing direction (important for avatars)

Make your character **face the Front view**: press `Numpad 1` (View → Viewpoint → Front). The character should be
looking straight at you. In Blender terms, the face points toward **-Y**.

The glTF exporter turns Blender's Z-up into the game's Y-up, and the game turns the model around so that a
character modeled facing the Front view walks face-first. If your avatar walks backward in the game, rotate it
180° around Z in Blender (`R Z 180`), apply the rotation (Ctrl+A), and export again.

## 3. Apply transforms

Select all your objects (`A` in Object Mode) and press **Ctrl+A → All Transforms**. This bakes the scale and rotation
into the mesh, so the export matches what you see. If you have an armature, apply transforms **before** parenting
and skinning (or apply them on both the armature and the mesh, then check the pose still looks right).

## 4. Making the mouth move when you talk

When you speak into your microphone, the game opens your avatar's mouth. It looks for these, **in this order**,
and uses the first one it finds:

### Option 1 (best): a shape key named `mouthOpen`

1. Select your head (or body) mesh.
2. Go to **Object Data Properties** (the green triangle icon) → **Shape Keys**.
3. Click **+** once. This creates the **Basis** key (the closed, resting face).
4. Click **+** again. This creates **Key 1**. Double-click it and rename it to **`mouthOpen`**.
5. With `mouthOpen` selected, go into **Edit Mode** (`Tab`) and move the vertices of the lower lip and jaw down
   so the mouth is wide open. Tip: select the lower jaw vertices, enable Proportional Editing (`O`), and press `G Z`.
6. Back in **Object Mode**, drag the `mouthOpen` **Value** slider between 0 and 1 to check that it opens nicely.
   Leave it at **0** before exporting.

If your teeth, tongue or beard are separate meshes, give each of them its own `mouthOpen` shape key too: the game
opens **every** mesh that has a matching key.

Other names that also work: `jawOpen`, `mouth_open`, `viseme_aa`, `aa`, `open` (case doesn't matter). This means
many ready-made avatars (for example ones with ARKit `jawOpen` or Oculus `viseme_aa` blend shapes) work out of the box.

### Option 2: a jaw bone named `jaw`

If your character is rigged, name the lower-jaw bone something containing **`jaw`** (for example `Jaw` or `jaw.001`).
The game rotates it around **its own X axis** by up to about 20°.

Test it: in **Pose Mode**, select the jaw bone and type `R X 20`. If the mouth **opens**, you're done (press
Esc to cancel). If it **closes** instead, rename the bone so its name also contains **`inv`** (e.g. `jaw_inv`) and
the game rotates it the other way. Make sure the jaw area of the mesh is weight-painted to the jaw bone.

### Option 3 (easiest): a separate object named `Mouth`

Model the mouth as its own object: for example a flattened dark sphere or disc stuck on the front of the face,
modeled in its **open** shape. Name the object **`Mouth`** (anything starting with "mouth" works, e.g. `Mouth_Black`).
The game squashes it vertically to a thin line when you're quiet and stretches it back to full size when you talk.
Put the object's origin at the center of the mouth so it squashes toward its middle.

### No mouth?

That's fine too: the game puts a small generated mouth on the front of your head so people can still see when
you're talking.

## 5. Optional animations: Idle and Walk

If your avatar has an armature, you can include animations. The game looks for an action whose name contains
**`Idle`** and one containing **`Walk`** (or **`Run`**), plays Idle while you stand still and crossfades to Walk while you move.
Without them the game adds a simple bob-and-sway to the whole model, which looks fine for simple characters.

1. Animate the idle loop in the **Action Editor** (Dope Sheet → Action Editor) and name the action **`Idle`**.
2. Click **New** (or the duplicate button) to make a second action, animate a walk cycle and name it **`Walk`**.
   Make the walk cycle travel **in place** (don't move the root forward).
3. Click the **shield** (fake user) icon on each action so Blender doesn't throw away the one that isn't active.
4. In the export settings, open **Animation** and keep the mode on **Actions** (the default in Blender 4.x; in 3.x
   leave "Group by NLA Track" off and "Export all actions" on, or Push Down each action into its own NLA track).
   Every action is then exported as its own animation.

## 6. Exporting

**File → Export → glTF 2.0 (.glb/.gltf)**, then in the right-hand panel:

| Setting | Value |
|---|---|
| **Format** | **glTF Binary (.glb)** (one file, textures packed inside) |
| Include → Limit to | **Selected Objects** (optional: select only what you want to export first) |
| Include → Custom Properties | off (not needed) |
| Transform → **+Y Up** | **ON** (default) |
| Mesh → **Apply Modifiers** | **ON** |
| Mesh → UVs, Normals | ON |
| Mesh → Vertex Colors / Color Attributes | ON if you painted colors |
| Animation → **Shape Keys** | **ON** (needed for `mouthOpen`) |
| Animation → **Skinning** | **ON** if rigged |
| Animation → **Animation** | **ON** if you made Idle/Walk |
| **Compression (Draco)** | **OFF** (the game does not load Draco-compressed files) |

Also don't use KTX2/Basis texture compression or "WebP only" texture output: plain PNG or JPEG images
(Image Format: Automatic) are the safe choice. Materials should use the **Principled BSDF** shader; base color,
metallic/roughness, normal and emission maps all export. Fancy node setups (procedural textures, etc.) don't
export: bake them to an image texture first.

Tip: drag your exported `.glb` into an online glTF viewer (or Blender's own File → Import → glTF) to double-check it.

## 7. Making a map

A map is just a scene: ground, buildings, props. Players can walk up surfaces with a slope up to about
45° (ramps, hills) and are blocked by steeper surfaces (walls). Some special object names:

| Object name starts with | What it does |
|---|---|
| **`Spawn`** | An **Empty** (Add → Empty → Plain Axes) where players appear. Put it a little above the floor. You can add several (`Spawn.001`, `Spawn.002`...) and a random one is used. It is invisible in the game. |
| **`Collider`** | An invisible wall/floor: hidden in the game but you can't walk through it. Great for blocking the map edges or giving a complicated statue a simple box collision. (e.g. `Collider_EdgeNorth`) |
| **`nocollide`** or **`nocol`** | Visible but you can walk through it: grass, flowers, hanging lamps, light beams, leaves. (e.g. `nocollide_Grass`) |

Everything else is visible and solid. (Blender's eye-icon visibility is **not** kept in the export: delete objects you don't want,
or tick **Include → Visible Objects** in the export settings.)

Tips:

- Make the ground **one big flat mesh** (or a few), at Z = 0 near the spawn point.
- Put invisible `Collider` boxes around the edges of your map so nobody walks off the world.
- Stairs: steps of about 0.2 m height work best. A ramp is always the safest way up.
- The map uses the game's own sky and sun lighting. Blender lights aren't needed (the game ignores most of them),
  and emission materials will glow.
- Keep it light so everyone's computer and phone can run it:
  - **under ~200,000 triangles** total (Statistics overlay in the viewport shows the count),
  - textures **2048×2048 max** (1024 is plenty for most things), reuse materials where you can,
  - a **.glb under ~50 MB** (the server allows up to 100 MB by default, but everyone has to download it).
  - fewer, bigger objects are faster than thousands of tiny ones (join small props with Ctrl+J).

## 8. Uploading in the game

1. Open the game in your browser and join.
2. Open the **Upload** panel.
3. Pick your `.glb` file and give it a name.
4. Choose **Avatar** or **Map**, and click upload (a progress bar shows the upload).
5. Click **Use as my avatar** (everyone sees your new avatar) or **Set as map for everyone** (everybody moves to the new map).

Uploaded files also appear in the list of uploads, so anyone can pick them later. To go back to the original plaza,
choose the default map in the same panel.

## Troubleshooting

| Problem | Fix |
|---|---|
| My avatar walks backward | It was modeled facing +Y. Rotate it 180° around Z, apply transforms, re-export. |
| My avatar is lying down | Turn **+Y Up** on in the export settings and apply rotation (Ctrl+A) before exporting. |
| The mouth doesn't move | Check the shape key is named `mouthOpen` and **Shape Keys** is checked in the export, or name the mouth object `Mouth`. |
| The model is invisible or black | Use a Principled BSDF material, check normals point outward (Edit Mode → Mesh → Normals → Recalculate Outside). |
| The upload is rejected | It must be a binary `.glb` (not `.gltf` + `.bin`, not `.blend`). Check the file size. |
| The map loads but I fall through the floor | The floor must be a real mesh (not a hidden one and not named `nocollide`). |
| The map loads and then switches back to the plaza | The file failed to load: re-export with Draco compression **off**. |
| Everything is slow | Reduce triangles and texture sizes (see the limits above). Use Decimate (Apply it before export). |
