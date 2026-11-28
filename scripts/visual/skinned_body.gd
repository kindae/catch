## Corps skinné (modèle GLB libre de droits, CC0) animé en mode HYBRIDE :
##  • clips d'animation réels de la bibliothèque (garde, marche, direct, crochet,
##    réactions, chute K.O., saut, sort, danse) recalés sur la frame data du coup ;
##  • pour tout le reste (coups de pied, prises, transformation, tombé…), les poses
##    procédurales d'AnimLib sont RETRANSFÉRÉES sur le squelette du modèle.
## Les deux sources sont fondues entre elles (slerp par os) pour éviter les sauts.
## Le costume est peint par le shader à partir de régions calculées sur les poids
## des os (aucune texture externe) ; yeux, bandeau, collier… sont attachés aux os.
class_name SkinnedBody
extends Node3D

const BODY_SHADER := preload("res://shaders/skin_body.gdshader")
const BLEND_TIME := 0.1

## Animation logique -> clip du modèle.
##  mode "attack" : recalé sur startup / active / recovery (contact détecté automatiquement)
##  mode "fit"    : étiré sur la durée de l'animation logique
##  mode "loop"   : joué en boucle à vitesse réelle (speed < 0 = à l'envers)
##  mode "hold"   : joué une fois puis figé sur la dernière image
##  upper         : clip utilisé pour le haut du corps (garde conservée en marchant)
const CLIPS := {
	&"idle": {"clip": "Punch_Enter", "mode": "hold_end"},
	&"walk_f": {"clip": "Walk", "mode": "loop", "speed": 1.15, "upper": "Punch_Enter"},
	&"walk_b": {"clip": "Walk", "mode": "loop", "speed": -0.95, "upper": "Punch_Enter"},
	&"jab": {"clip": "Punch_Jab", "mode": "attack"},
	&"cross": {"clip": "Punch_Cross", "mode": "attack"},
	&"hit_high": {"clip": "Hit_Head", "mode": "fit", "frames": 22},
	&"hit_high2": {"clip": "Hit_Head", "mode": "fit", "frames": 22},
	&"hit_mid": {"clip": "Hit_Chest", "mode": "fit", "frames": 24},
	&"ko_fall": {"clip": "Death01", "mode": "hold", "speed": 1.2},
	&"jump": {"clip": "Jump_Start", "mode": "fit", "frames": 40, "from": 0.25},
	&"land": {"clip": "Jump_Land", "mode": "fit", "frames": 8, "to": 0.45},
	&"cast_push": {"clip": "Spell_Simple_Shoot", "mode": "attack"},
	&"intro_dance": {"clip": "Dance", "mode": "loop", "speed": 1.0},
}

## Articulation procédurale -> os du modèle (squelette Rigify « DEF- »).
const RETARGET := {
	&"pelvis": "DEF-hips", &"spine": "DEF-spine.001", &"chest": "DEF-spine.003",
	&"neck": "DEF-neck", &"head": "DEF-head",
	&"sh_l": "DEF-upper_arm.L", &"el_l": "DEF-forearm.L", &"hd_l": "DEF-hand.L",
	&"sh_r": "DEF-upper_arm.R", &"el_r": "DEF-forearm.R", &"hd_r": "DEF-hand.R",
	&"hip_l": "DEF-thigh.L", &"kn_l": "DEF-shin.L", &"ft_l": "DEF-foot.L",
	&"hip_r": "DEF-thigh.R", &"kn_r": "DEF-shin.R", &"ft_r": "DEF-foot.R",
}

## Os considérés comme « haut du corps » (masque pour la marche en garde).
const UPPER_PREFIX := ["DEF-spine.002", "DEF-spine.003", "DEF-neck", "DEF-head", "DEF-shoulder", "DEF-upper_arm",
	"DEF-forearm", "DEF-hand", "DEF-f_", "DEF-thumb"]

static var _contact_cache: Dictionary = {}
## Mesure du coût d'animation (benchmark).
static var stat_us := 0
static var stat_calls := 0

var rig  # FighterRig
var model: Node3D
var skeleton: Skeleton3D
var player: AnimationPlayer
var material: ShaderMaterial
var bone_count := 0
var _parent: PackedInt32Array
var _rest_local: Array[Quaternion] = []
var _rest_pos: Array[Vector3] = []
var _offset: Dictionary = {}        # os -> quaternion de correspondance (pose T)
var _bone_of: Dictionary = {}       # articulation -> index d'os
var _is_upper: PackedByteArray
var _hips := -1
var _hip_scale := 1.0
var _hips_parent_inv := Basis()
var _model_basis := Basis()

var _cur_rot: Array[Quaternion] = []
var _cur_hips := Vector3.ZERO
var _snap_rot: Array[Quaternion] = []
var _snap_hips := Vector3.ZERO
var _blend := 1.0
var _cur_anim: StringName = &""
## Cadence de marche adaptée à la vitesse du combattant (pas de glissement des pieds).
var walk_cadence := 1.0

func setup(r, model_path: String, data: FighterData, costume: Dictionary) -> bool:
	rig = r
	var scene: PackedScene = load(model_path)
	if scene == null:
		return false
	model = scene.instantiate()
	add_child(model)
	var sks := model.find_children("*", "Skeleton3D", true, false)
	var aps := model.find_children("*", "AnimationPlayer", true, false)
	if sks.is_empty() or aps.is_empty():
		return false
	skeleton = sks[0]
	player = aps[0]
	player.callback_mode_process = AnimationMixer.ANIMATION_CALLBACK_MODE_PROCESS_MANUAL
	player.playback_default_blend_time = 0.0
	# le modèle regarde +Z, nos combattants regardent -Z
	model.rotation.y = PI
	walk_cadence = data.walk_speed / 2.2
	var bw := sqrt(data.bulk)
	model.scale = Vector3(bw, data.height, bw)
	_model_basis = model.transform.basis
	bone_count = skeleton.get_bone_count()
	_parent.resize(bone_count)
	_is_upper.resize(bone_count)
	for i in bone_count:
		_parent[i] = skeleton.get_bone_parent(i)
		_rest_local.append(skeleton.get_bone_rest(i).basis.get_rotation_quaternion())
		_rest_pos.append(skeleton.get_bone_rest(i).origin)
		var n := skeleton.get_bone_name(i)
		_is_upper[i] = 1 if UPPER_PREFIX.any(func(p): return n.begins_with(p)) else 0
	_cur_rot = _rest_local.duplicate()
	_snap_rot = _rest_local.duplicate()
	_hips = skeleton.find_bone("DEF-hips")
	if _parent[_hips] >= 0:
		_hips_parent_inv = skeleton.get_bone_global_rest(_parent[_hips]).basis.inverse()
	_bind_retarget()
	_build_material(data, costume)
	_build_attachments(data, costume)
	return true

# ------------------------------------------------------------------ correspondance des poses
## Pose T commune : nos bras en croix (épaules ±90° en Z), tout le reste au repos.
func _bind_retarget() -> void:
	var tpose := {&"sh_l": Vector3(0, 0, -90), &"sh_r": Vector3(0, 0, 90)}
	var our_global := _our_globals(tpose)
	var rest_global := _rest_globals()
	for j in RETARGET:
		var bi := skeleton.find_bone(RETARGET[j])
		if bi < 0 or not our_global.has(j):
			continue
		_bone_of[j] = bi
		# rotation du squelette exprimée dans l'espace de notre rig (modèle tourné de 180°)
		var bone_q := _model_rot() * rest_global[bi]
		_offset[j] = (our_global[j] as Quaternion).inverse() * bone_q
	_hip_scale = skeleton.get_bone_global_rest(_hips).origin.y / maxf(0.01, rig.joints[&"pelvis"].position.y if rig.joints.has(&"pelvis") else 1.0)

func _model_rot() -> Quaternion:
	return Quaternion(Vector3.UP, PI)

func _rest_globals() -> Array[Quaternion]:
	var g: Array[Quaternion] = []
	g.resize(bone_count)
	for i in bone_count:
		var p := _parent[i]
		g[i] = _rest_local[i] if p < 0 else g[p] * _rest_local[i]
	return g

## Rotations globales de nos articulations pour une pose donnée (sans toucher aux nœuds).
func _our_globals(pose: Dictionary) -> Dictionary:
	var out := {}
	var order := [[&"pelvis", &""], [&"spine", &"pelvis"], [&"chest", &"spine"], [&"neck", &"chest"], [&"head", &"neck"],
		[&"sh_l", &"chest"], [&"el_l", &"sh_l"], [&"hd_l", &"el_l"], [&"sh_r", &"chest"], [&"el_r", &"sh_r"], [&"hd_r", &"el_r"],
		[&"hip_l", &"pelvis"], [&"kn_l", &"hip_l"], [&"ft_l", &"kn_l"], [&"hip_r", &"pelvis"], [&"kn_r", &"hip_r"], [&"ft_r", &"kn_r"]]
	for o in order:
		var e: Vector3 = pose.get(o[0], Vector3.ZERO)
		var q := Quaternion.from_euler(e * (PI / 180.0))
		out[o[0]] = q if o[1] == &"" else (out[o[1]] as Quaternion) * q
	return out

# ------------------------------------------------------------------ mise à jour
## anim / frame / marks : état logique ; pose : pose procédurale échantillonnée.
func update(anim: StringName, frame: float, marks: Vector3i, pose: Dictionary, dt: float) -> void:
	var t_start := Time.get_ticks_usec()
	_update(anim, frame, marks, pose, dt)
	stat_us += Time.get_ticks_usec() - t_start
	stat_calls += 1

func _update(anim: StringName, frame: float, marks: Vector3i, pose: Dictionary, dt: float) -> void:
	if anim != _cur_anim:
		_cur_anim = anim
		_snap_rot = _cur_rot.duplicate()
		_snap_hips = _cur_hips
		_blend = 0.0
	var target_rot: Array[Quaternion]
	var target_hips := Vector3.ZERO
	var info: Dictionary = CLIPS.get(anim, {})
	if not info.is_empty() and player.has_animation(info.clip):
		target_rot = _clip_pose(info, frame, marks)
		target_hips = skeleton.get_bone_pose_position(_hips) - _rest_pos[_hips]
	else:
		target_rot = _retarget_pose(pose)
		var p: Vector3 = pose.get(&"pos", Vector3.ZERO)
		# décalage du bassin : espace rig -> espace squelette (modèle tourné de 180°)
		# -> repère local de l'os parent (l'os « root » du modèle est couché)
		target_hips = _hips_parent_inv * (Vector3(-p.x, p.y, -p.z) * _hip_scale)
	_blend = minf(1.0, _blend + dt / BLEND_TIME)
	var w := _blend * _blend * (3.0 - 2.0 * _blend)
	for i in bone_count:
		var q: Quaternion = target_rot[i]
		if w < 1.0:
			q = _snap_rot[i].slerp(q, w)
		_cur_rot[i] = q
		skeleton.set_bone_pose_rotation(i, q)
	_cur_hips = _snap_hips.lerp(target_hips, w) if w < 1.0 else target_hips
	skeleton.set_bone_pose_position(_hips, _rest_pos[_hips] + _cur_hips)

func _clip_time(info: Dictionary, frame: float, marks: Vector3i, length: float) -> float:
	var t0: float = info.get("from", 0.0) * length
	var t1: float = info.get("to", 1.0) * length
	match info.mode:
		"attack":
			var contact := _contact_time(info.clip)
			if marks == Vector3i.ZERO:
				return clampf(frame / 60.0, 0.0, length)
			if frame <= marks.x:
				return frame / maxf(1.0, marks.x) * contact
			var after := contact + 0.06
			if frame <= marks.y:
				return lerpf(contact, after, (frame - marks.x) / maxf(1.0, marks.y - marks.x))
			return lerpf(after, length, (frame - marks.y) / maxf(1.0, marks.z - marks.y))
		"fit":
			return lerpf(t0, t1, clampf(frame / float(info.get("frames", 20)), 0.0, 1.0))
		"loop":
			var sp: float = info.get("speed", 1.0) * (walk_cadence if info.clip == "Walk" else 1.0)
			return fposmod(frame / 60.0 * sp, length)
		"hold":
			return minf(frame / 60.0 * info.get("speed", 1.0), length)
		"hold_end":
			return length
	return 0.0

func _sample(clip: String, t: float) -> void:
	if player.current_animation != clip:
		player.play(clip)
	player.seek(t, true)

func _clip_pose(info: Dictionary, frame: float, marks: Vector3i) -> Array[Quaternion]:
	var out: Array[Quaternion] = []
	out.resize(bone_count)
	if info.has("upper"):
		var up: Animation = player.get_animation(info.upper)
		_sample(info.upper, up.length)
		for i in bone_count:
			if _is_upper[i]:
				out[i] = skeleton.get_bone_pose_rotation(i)
	var a: Animation = player.get_animation(info.clip)
	_sample(info.clip, _clip_time(info, frame, marks, a.length))
	for i in bone_count:
		if not (info.has("upper") and _is_upper[i]):
			out[i] = skeleton.get_bone_pose_rotation(i)
	# léger souffle en garde
	if info.get("mode") == "hold_end" and _hips >= 0:
		var b := sin(Time.get_ticks_msec() * 0.004) * 0.012
		skeleton.set_bone_pose_position(_hips, skeleton.get_bone_pose_position(_hips) + Vector3(0, b, 0))
	return out

## Instant d'impact d'un clip de frappe : moment où une main est le plus en avant.
func _contact_time(clip: String) -> float:
	if _contact_cache.has(clip):
		return _contact_cache[clip]
	var a: Animation = player.get_animation(clip)
	var hl := skeleton.find_bone("DEF-hand.L")
	var hr := skeleton.find_bone("DEF-hand.R")
	var best := a.length * 0.4
	var best_z := -1e9
	var steps := 30
	for s in steps + 1:
		var t := a.length * s / steps
		_sample(clip, t)
		for h in [hl, hr]:
			var z := skeleton.get_bone_global_pose(h).origin.z
			if z > best_z:
				best_z = z
				best = t
	_contact_cache[clip] = best
	return best

func _retarget_pose(pose: Dictionary) -> Array[Quaternion]:
	var ours := _our_globals(pose)
	var inv_model := _model_rot().inverse()
	var g: Array[Quaternion] = []
	g.resize(bone_count)
	var out: Array[Quaternion] = []
	out.resize(bone_count)
	var mapped := {}
	for j in _bone_of:
		mapped[_bone_of[j]] = j
	for i in bone_count:
		var p := _parent[i]
		if mapped.has(i):
			var j: StringName = mapped[i]
			# rotation globale voulue (espace squelette)
			g[i] = inv_model * (ours[j] as Quaternion) * (_offset[j] as Quaternion)
			out[i] = g[i] if p < 0 else (g[p].inverse() * g[i]).normalized()
		else:
			out[i] = _rest_local[i]
			g[i] = out[i] if p < 0 else g[p] * out[i]
	return out

# ------------------------------------------------------------------ apparence
## Régions du costume (couleur de sommet R) calculées depuis l'os dominant :
## 0 peau, 0.25 short, 0.5 bottes, 0.75 accessoires (protège-poignets), 1 masque.
func _build_material(data: FighterData, costume: Dictionary) -> void:
	var mi: MeshInstance3D = model.find_children("*", "MeshInstance3D", true, false)[0]
	var src: Mesh = mi.mesh
	var dst := ArrayMesh.new()
	var bone_names := []
	for i in bone_count:
		bone_names.append(skeleton.get_bone_name(i))
	var head_y := skeleton.get_bone_global_rest(skeleton.find_bone("DEF-head")).origin.y
	for s in src.get_surface_count():
		var arr := src.surface_get_arrays(s)
		var verts: PackedVector3Array = arr[Mesh.ARRAY_VERTEX]
		var bones: PackedInt32Array = arr[Mesh.ARRAY_BONES]
		var weights: PackedFloat32Array = arr[Mesh.ARRAY_WEIGHTS]
		var per := bones.size() / maxi(1, verts.size())
		var colors := PackedColorArray()
		colors.resize(verts.size())
		var uv2 := PackedVector2Array()
		uv2.resize(verts.size())
		for v in verts.size():
			var best := 0
			var bw := -1.0
			for k in per:
				if weights[v * per + k] > bw:
					bw = weights[v * per + k]
					best = bones[v * per + k]
			var bn: String = bone_names[best]
			var p := verts[v]
			var region := 0.0
			if bn.begins_with("DEF-hips") or bn == "DEF-spine.001" and p.y < 1.0:
				region = 0.25
			elif bn.begins_with("DEF-thigh"):
				region = 0.25 if p.y > 0.76 else 0.0
			elif bn.begins_with("DEF-shin"):
				region = 0.5 if p.y < 0.34 else (0.75 if p.y > 0.49 and p.y < 0.56 else 0.0)
			elif bn.begins_with("DEF-foot") or bn.begins_with("DEF-toe"):
				region = 0.5
			elif bn.begins_with("DEF-forearm") and absf(p.x) > 0.58:
				region = 0.75
			elif bn.begins_with("DEF-head") and data.mask and p.y > head_y + 0.07:
				region = 1.0
			colors[v] = Color(region, 0, 0, 1)
			uv2[v] = Vector2(p.x, p.y)
		arr[Mesh.ARRAY_COLOR] = colors
		arr[Mesh.ARRAY_TEX_UV2] = uv2
		var flags := Mesh.ARRAY_FLAG_USE_8_BONE_WEIGHTS if per == 8 else 0
		dst.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr, [], {}, flags)
	mi.mesh = dst
	material = ShaderMaterial.new()
	material.shader = BODY_SHADER
	material.set_shader_parameter("skin_color", data.skin_color)
	material.set_shader_parameter("paint_color", data.paint_color)
	material.set_shader_parameter("paint_pattern", data.paint_pattern)
	material.set_shader_parameter("glow_color", data.aura_color)
	material.set_shader_parameter("trunks_a", costume.get("trunks", Color.RED))
	material.set_shader_parameter("trunks_b", costume.get("trunks2", Color.YELLOW))
	material.set_shader_parameter("trunks_pattern", costume.get("pattern", 0))
	material.set_shader_parameter("boots", costume.get("boots", Color(0.1, 0.1, 0.1)))
	material.set_shader_parameter("accent", costume.get("accent", Color.YELLOW))
	material.set_shader_parameter("mask_a", costume.get("trunks", Color.BLUE))
	material.set_shader_parameter("mask_b", costume.get("trunks2", Color.YELLOW))
	mi.material_override = material

func _attach(bone: String, mesh: Mesh, mat: Material, model_xform: Transform3D) -> MeshInstance3D:
	var bi := skeleton.find_bone(bone)
	var ba := BoneAttachment3D.new()
	ba.bone_idx = bi
	skeleton.add_child(ba)
	var mi := MeshInstance3D.new()
	mi.mesh = mesh
	mi.material_override = mat
	mi.transform = skeleton.get_bone_global_rest(bi).affine_inverse() * model_xform
	ba.add_child(mi)
	return mi

## Accessoires attachés aux os (positions exprimées sur le modèle au repos, face +Z).
func _build_attachments(data: FighterData, costume: Dictionary) -> void:
	var head := skeleton.get_bone_global_rest(skeleton.find_bone("DEF-head")).origin
	var c := head + Vector3(0, 0.1, 0)
	# yeux (s'illuminent pendant la transformation) et sourcils
	for s in [-1.0, 1.0]:
		_attach("DEF-head", MeshFactory.ellipsoid(0.017, 0.011, 0.008), rig.mat_eyes, Transform3D(Basis(), c + Vector3(s * 0.037, 0.012, 0.098)))
		_attach("DEF-head", MeshFactory.ellipsoid(0.026, 0.006, 0.01), rig.mat_dark, Transform3D(Basis(Vector3.FORWARD, s * 0.14), c + Vector3(s * 0.038, 0.034, 0.1)))
	_attach("DEF-head", MeshFactory.ellipsoid(0.017, 0.026, 0.022), material, Transform3D(Basis(), c + Vector3(0, -0.012, 0.108)))
	if data.hair_style == 1:
		_attach("DEF-head", MeshFactory.dome(0.1, 0.12, 0.112, 0.15), rig.mat_dark, Transform3D(Basis(), c + Vector3(0, 0.012, -0.01)))
	if data.beard:
		_attach("DEF-head", MeshFactory.ellipsoid(0.06, 0.04, 0.05), rig.mat_dark, Transform3D(Basis(), c + Vector3(0, -0.075, 0.06)))
	if data.headband:
		var band := StandardMaterial3D.new()
		band.albedo_color = costume.get("trunks2", Color.YELLOW)
		_attach("DEF-head", MeshFactory.torus(0.1, 0.013, 1.0, 1.1), band, Transform3D(Basis(Vector3.RIGHT, 0.12), c + Vector3(0, 0.045, -0.005)))
	if data.necklace:
		var neck := skeleton.get_bone_global_rest(skeleton.find_bone("DEF-neck")).origin
		_attach("DEF-spine.003", MeshFactory.torus(0.095, 0.012, 1.0, 0.85), rig.mat_gold, Transform3D(Basis(Vector3.RIGHT, 0.45), neck + Vector3(0, -0.04, 0.03)))
		_attach("DEF-spine.003", MeshFactory.ellipsoid(0.022, 0.03, 0.01), rig.mat_gold, Transform3D(Basis(), neck + Vector3(0, -0.1, 0.11)))
	if data.shoulder_pads:
		var sh := skeleton.get_bone_global_rest(skeleton.find_bone("DEF-upper_arm.R")).origin
		_attach("DEF-upper_arm.R", MeshFactory.ellipsoid(0.085, 0.07, 0.09), rig.mat_trunks, Transform3D(Basis(), sh + Vector3(-0.04, 0.03, 0)))

func set_effects(flash: float, glow: float, aura: Material) -> void:
	material.set_shader_parameter("flash", flash)
	material.set_shader_parameter("glow", glow)
	if material.next_pass != aura:
		material.next_pass = aura

func bone_global(name: StringName) -> Vector3:
	var map := {&"chest": "DEF-spine.003", &"hd_r": "DEF-hand.R", &"hd_l": "DEF-hand.L", &"head": "DEF-head", &"pelvis": "DEF-hips"}
	var b := skeleton.find_bone(map.get(name, "DEF-spine.003"))
	return skeleton.global_transform * skeleton.get_bone_global_pose(b).origin
