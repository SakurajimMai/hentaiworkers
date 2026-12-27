package de.ixacg.animestream.player

import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private const val BOOST_HOLD_MS = 600L
private val SYSTEM_BAR_EDGE_GUARD = 20.dp

/**
 * Recognises the player's touch vocabulary and reports it as intent. Deliberately knows nothing
 * about Media3 or the chrome, so the screen keeps every playback decision in one place.
 *
 * A press that turns into a drag must not also start the hold-to-boost gesture, so the boost is
 * armed on a timer and released by either the drag starting or the finger lifting.
 */
@Composable
internal fun PlayerGestureLayer(
    enabled: Boolean,
    locked: Boolean,
    widthPx: Float,
    heightPx: Float,
    onToggleControls: () -> Unit,
    onZoneTap: (PlayerUiPolicy.TapZone) -> Unit,
    onBoostChange: (Boolean) -> Unit,
    onScrubStart: () -> Unit,
    onScrubDelta: (Float) -> Unit,
    onScrubEnd: () -> Unit,
    onLevelStart: (PlayerUiPolicy.DragAxis) -> Unit,
    onLevelDelta: (PlayerUiPolicy.DragAxis, Float) -> Unit,
    onLevelEnd: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val edgeGuardPx = with(LocalDensity.current) { SYSTEM_BAR_EDGE_GUARD.toPx() }
    val lockedState by rememberUpdatedState(locked)
    val toggleControls by rememberUpdatedState(onToggleControls)
    val zoneTap by rememberUpdatedState(onZoneTap)
    val boostChange by rememberUpdatedState(onBoostChange)
    val scrubStart by rememberUpdatedState(onScrubStart)
    val scrubDelta by rememberUpdatedState(onScrubDelta)
    val scrubEnd by rememberUpdatedState(onScrubEnd)
    val levelStart by rememberUpdatedState(onLevelStart)
    val levelDelta by rememberUpdatedState(onLevelDelta)
    val levelEnd by rememberUpdatedState(onLevelEnd)

    Box(
        modifier =
            modifier
                .fillMaxSize()
                .pointerInput(enabled, widthPx) {
                    if (!enabled) return@pointerInput
                    var boosted = false
                    var dragging = false
                    detectTapGestures(
                        onTap = { toggleControls() },
                        onDoubleTap = { offset ->
                            if (!lockedState) zoneTap(PlayerUiPolicy.tapZone(offset.x, widthPx))
                        },
                        onPress = {
                            dragging = false
                            boosted = false
                            val armed =
                                scope.launch {
                                    delay(BOOST_HOLD_MS)
                                    if (!lockedState && !dragging) {
                                        boosted = true
                                        boostChange(true)
                                    }
                                }
                            tryAwaitRelease()
                            armed.cancel()
                            dragging = true
                            if (boosted) {
                                boosted = false
                                boostChange(false)
                            }
                        },
                    )
                }
                .pointerInput(enabled, locked, widthPx, heightPx, edgeGuardPx) {
                    if (!enabled || locked) return@pointerInput
                    var axis = PlayerUiPolicy.DragAxis.Seek
                    var startX = 0f
                    var rawDx = 0f
                    var rawDy = 0f
                    var accumulatedDelta = 0f
                    var decided = false
                    var ignoredEdge = false

                    fun finishActiveGesture() {
                        if (decided) {
                            if (axis == PlayerUiPolicy.DragAxis.Seek) {
                                scrubEnd()
                            } else {
                                levelEnd()
                            }
                        }
                        decided = false
                        ignoredEdge = false
                    }

                    detectDragGestures(
                        onDragStart = { offset ->
                            startX = offset.x
                            rawDx = 0f
                            rawDy = 0f
                            accumulatedDelta = 0f
                            decided = false
                            axis = PlayerUiPolicy.DragAxis.Seek
                            ignoredEdge = PlayerUiPolicy.isInSystemBarEdge(offset.y, heightPx, edgeGuardPx)
                            if (!ignoredEdge) {
                                boostChange(false)
                            }
                        },
                        onDragEnd = { finishActiveGesture() },
                        onDragCancel = { finishActiveGesture() },
                        onDrag = { change, amount ->
                            if (ignoredEdge) return@detectDragGestures
                            change.consume()
                            if (!decided) {
                                rawDx += amount.x
                                rawDy += amount.y
                                if (!PlayerUiPolicy.hasExceededDragSlop(rawDx, rawDy)) {
                                    return@detectDragGestures
                                }
                                boostChange(false)
                                axis = PlayerUiPolicy.dragAxis(startX, widthPx, rawDx, rawDy)
                                decided = true
                                accumulatedDelta = 0f
                                if (axis == PlayerUiPolicy.DragAxis.Seek) {
                                    scrubStart()
                                    scrubDelta(0f)
                                } else {
                                    levelStart(axis)
                                    levelDelta(axis, 0f)
                                }
                                return@detectDragGestures
                            }
                            if (axis == PlayerUiPolicy.DragAxis.Seek) {
                                accumulatedDelta += amount.x
                                scrubDelta(accumulatedDelta)
                            } else {
                                accumulatedDelta += amount.y
                                levelDelta(axis, accumulatedDelta)
                            }
                        },
                    )
                },
    )
}
