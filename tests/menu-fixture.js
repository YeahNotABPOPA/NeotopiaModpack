'use strict';
// Only the read-side interfaces used by the menu. No network or automation.
NEO_BUTTERFLIES.forEach(function (species) {
  if (species.sprite && species.sprite.indexOf('data:') !== 0) species.sprite = '';
});
Neo.game = { world: null, me: null, read: function () { return this; }, inWorld: function () { return false; } };
Neo.net = { stats: { hooked: false }, position: null, onMessage: function () {} };
Neo.actions = { groundDrops: function () { return []; }, stopFishing: function () {} };
Neo.player = { snapshot: function () {
  return { name: 'Offline preview', world: '', gems: 0, hp: 100, maxHp: 100,
    slots: { used: 0, max: 10 }, inventory: {} };
}, count: function () { return 0; } };
if (new URLSearchParams(location.search).has('farm')) {
  var demoRows = Array.from({ length: 12 }, function () {
    return Array.from({ length: 18 }, function () { return { type: 'AIR' }; });
  });
  demoRows[7][1] = { type: 'BARN_BLOCK' };
  demoRows[7][15] = { type: 'BARN_BLOCK' };
  for (var demoX = 5; demoX <= 11; demoX += 1) demoRows[7][demoX] = { type: 'WOODEN_PLATFORM' };
  demoRows[6][6] = { type: 'TREE', meta: {
    seedItemId: 'WOODEN_PLATFORM_SEED', growthStage: 4, growTime: 178
  } };
  Neo.game.world = { name: 'OFFLINE', blocks: demoRows, droppedItems: [] };
  Neo.game.me = { pos: { x: 165, y: 198 }, isGrounded: true };
}
