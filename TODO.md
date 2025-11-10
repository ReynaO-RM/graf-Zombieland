# TODO: Add Stutter Effect to Survivor

## Completed Tasks
- [x] Analyze code and understand survivor movement logic
- [x] Brainstorm stutter implementation using sinusoidal offset based on survivorStutterPhase

## Pending Tasks
- [ ] Add basePosition property to Player class for stutter offset
- [ ] Modify survivor movement to update basePosition instead of model.position
- [ ] Apply stutter offset to model.position after movement using sin/cos of survivorStutterPhase
- [ ] Update reiniciarJuego to reset basePosition
- [ ] Update setModelAndMixer to initialize basePosition
- [ ] Test stutter effect visually during survivor movement
- [ ] Ensure stutter doesn't interfere with collision detection or game logic
