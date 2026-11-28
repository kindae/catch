extends SceneTree
func _initialize() -> void:
	var inst: Node = (load("res://assets/characters/ual/ual_mannequin.glb") as PackedScene).instantiate()
	root.add_child(inst)
	var sk: Skeleton3D = inst.find_children("*", "Skeleton3D", true, false)[0]
	var ap: AnimationPlayer = inst.find_children("*", "AnimationPlayer", true, false)[0]
	var ok := true
	for i in sk.get_bone_count():
		if sk.get_bone_parent(i) >= i: ok = false
	print("parents_before_children=", ok, " path=", inst.get_path_to(sk), " ap_root=", ap.root_node)
	for n in ["root","DEF-hips","DEF-spine.001","DEF-neck","DEF-head","DEF-shoulder.L"]:
		var i := sk.find_bone(n)
		print(n, " ", sk.get_bone_global_rest(i).origin, " y=", sk.get_bone_global_rest(i).basis.y)
	for a in ["Idle","Walk","Dance","Jump","Crouch_Idle","Spell_Simple_Enter"]:
		print(a, " ", ap.get_animation(a).length)
	print(ap.get_animation("Punch_Jab").track_get_path(0), " ", ap.get_animation("Punch_Jab").track_get_type(0))
	root.remove_child(inst); inst.free()
	quit()
