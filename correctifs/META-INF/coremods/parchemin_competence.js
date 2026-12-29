// Improvable Skills 3 (20.1.13), ItemAbilityScroll.appendHoverText :
//     if (PROXY.hasShiftDown()) { ... worldIn.getRecipeManager() ... }
// Minecraft appelle cette methode sans monde (worldIn == null) quand il prepare la recherche de
// l'inventaire creatif. Avec Maj enfoncee, le jeu plante. On ajoute donc la condition manquante :
//     if (PROXY.hasShiftDown() && worldIn != null) { ... }
function initializeCoreMod() {
    var ASMAPI = Java.type('net.minecraftforge.coremod.api.ASMAPI');
    var Opcodes = Java.type('org.objectweb.asm.Opcodes');
    var InsnList = Java.type('org.objectweb.asm.tree.InsnList');
    var VarInsnNode = Java.type('org.objectweb.asm.tree.VarInsnNode');
    var JumpInsnNode = Java.type('org.objectweb.asm.tree.JumpInsnNode');

    return {
        'parchemin_competence': {
            'target': {
                'type': 'METHOD',
                'class': 'org.zeith.improvableskills.custom.items.ItemAbilityScroll',
                'methodName': 'm_7373_',
                'methodDesc': '(Lnet/minecraft/world/item/ItemStack;Lnet/minecraft/world/level/Level;Ljava/util/List;Lnet/minecraft/world/item/TooltipFlag;)V'
            },
            'transformer': function (method) {
                var code = method.instructions;
                for (var i = 0; i < code.size() - 1; i++) {
                    var call = code.get(i);
                    var jump = code.get(i + 1);
                    if (call.getOpcode() === Opcodes.INVOKEVIRTUAL && call.name == 'hasShiftDown' && jump.getOpcode() === Opcodes.IFEQ) {
                        var check = new InsnList();
                        check.add(new VarInsnNode(Opcodes.ALOAD, 2));
                        check.add(new JumpInsnNode(Opcodes.IFNULL, jump.label));
                        code.insert(jump, check);
                        ASMAPI.log('INFO', 'ASTRALITE : correctif applique a ItemAbilityScroll');
                        return method;
                    }
                }
                ASMAPI.log('WARN', 'ASTRALITE : ItemAbilityScroll a change, correctif non applique');
                return method;
            }
        }
    };
}
