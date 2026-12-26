"""Run the generated script in HA with in-memory players. See spec.test.ts."""
import asyncio
import json
import sys

from homeassistant import loader
from homeassistant.components.media_player import MediaType, RepeatMode
from homeassistant.components.script.config import async_validate_config_item
from homeassistant.core import Context, CoreState, HomeAssistant, callback
from homeassistant.helpers import device_registry, trigger
from homeassistant.helpers.script import Script

config, defaults = json.load(sys.stdin)
speaker, ma = defaults["speaker"], defaults["ma_player"]
brown = "builtin://track//media/brown-noise/brown-noise-loop.flac"
rain = "builtin://track//media/sleep-sounds/rain-loop.flac"
ocean = "builtin://track//media/sleep-sounds/ocean-loop.flac"
direct = "media-source://media_source/local/music/song.flac"


async def main():
    hass = HomeAssistant("/tmp")
    loader.async_setup(hass)
    hass.data[trigger.TRIGGERS] = {}
    hass.data[trigger.TRIGGER_PLATFORM_SUBSCRIPTIONS] = []
    device_registry.async_setup(hass)
    await device_registry.async_load(hass, load_empty=True)
    hass.state = CoreState.running
    validated = await async_validate_config_item(hass, "totem_alarm_ring", config)
    script = Script(hass, validated["sequence"], "ring", "script")
    events, calls, lights, by = [], [], [], []
    command_extra = {}  # merged into every dismiss the fixture sends

    def set_player(player, state, uri=None):
        attrs = dict(volume_level=0.32, supported_features=2, media_content_id=uri,
                     media_content_type=MediaType.MUSIC, media_position=42)
        if player == ma:
            attrs.update(active_queue=queue_id, repeat=RepeatMode.ONE, mass_player_type="player")
        hass.states.async_set(player, state, attrs)

    async def service(call):
        data = call.data
        target = data["entity_id"][0]
        uri = data.get("media_content_id") or data.get("media_id")
        value = next((data[key] for key in ("volume_level", "repeat", "seek_position")
                      if key in data), uri)
        calls.append((call.service, target, value))
        if call.service == "media_stop":
            if stop_delay:
                hass.loop.call_later(stop_delay, set_player, target, "idle")
            else:
                set_player(target, "idle")
        elif call.service == "media_play":
            if queue:
                item = change if events.count("ringing") > 1 else queue
                hass.loop.call_later(resume_delay, set_player, target, "playing", item)
        elif call.service == "play_media":
            if stop_delay and uri == direct:
                hass.loop.call_later(stop_delay / 2, set_player, target, "playing", uri)
                return
            if target == speaker and interrupted:
                if delayed:
                    hass.loop.call_later(0.1, set_player, ma, "idle")
                else:
                    set_player(ma, "idle", uri if mirror else None)
            set_player(target, "playing", uri)

    for name in ("media_play", "play_media", "media_stop", "volume_set", "repeat_set", "media_seek"):
        hass.services.async_register("media_player", name, service)
    hass.services.async_register("music_assistant", "play_media", service)

    async def light_on(call):
        lights.extend(call.data["entity_id"])
    hass.services.async_register("light", "turn_on", light_on)

    @callback
    def event_received(event):
        event_name = event.event_type.removeprefix("totem_alarm_")
        events.append(event_name)
        if event_name == "dismissed":
            by.append(event.data.get("by"))
        if event_name == "ringing" or (event_name == "snoozed" and cancel):
            action = "snooze" if snooze and len(events) == 1 else "dismiss"
            data = {"action": action, **(command_extra if action == "dismiss" else {})}
            hass.loop.call_later(0.05, hass.bus.async_fire, "totem_alarm_command", data)
        if event_name == "snoozed" and not cancel:
            hass.loop.call_later(0.15, set_player, ma, "playing" if change else "idle", change)

    for name in ("ringing", "snoozed", "dismissed"):
        hass.bus.async_listen("totem_alarm_" + name, event_received)

    async def run(uri, *, state="playing", native=False, **options):
        events.clear()
        calls.clear()
        set_player(ma, "idle" if native else state, None if native else uri)
        set_player(speaker, state, uri if native else None)
        async with asyncio.timeout(20):
            await script.async_run({**defaults, "snooze_seconds": 1, **options}, Context())
        assert events[-1] == "dismissed", events
        stop = next(i for i, call in enumerate(calls) if call[0] == "media_stop")
        return calls[stop + 1:]

    queue_id, interrupted, mirror, delayed = speaker, True, False, False
    resume_delay = stop_delay = 0
    queue, snooze, cancel, change = brown, True, True, None
    restored = await run(brown)
    assert events == ["ringing", "snoozed", "dismissed"]
    assert restored == [("volume_set", speaker, 0.32), ("media_play", ma, None),
                        ("media_seek", ma, 42), ("repeat_set", ma, "one")], restored

    snooze, cancel = False, False
    resume_delay, queue = 3.5, "library://track/1"
    restored = await run(queue)
    assert ("media_play", ma, None) in restored and ("play_media", ma, queue) not in restored
    resume_delay, queue = 0, None
    restored = await run(rain)
    assert ("play_media", ma, rain) in restored and ("repeat_set", ma, "one") in restored
    mirror = True
    restored = await run(brown)
    assert ("play_media", ma, brown) in restored and ("media_play", ma, None) not in restored
    mirror = False
    restored = await run(ocean, kind="spotify", playlist="library://playlist/1")
    assert ("play_media", ma, ocean) in restored and ("media_play", ma, None) not in restored
    assert ("repeat_set", ma, "one") in restored
    # The player reports the old alarm as playing until its stop command lands.
    stop_delay = 0.1
    restored = await run(direct, native=True, ma_player="")
    await asyncio.sleep(stop_delay * 2)
    assert hass.states.is_state(speaker, "playing"), restored
    stop_delay = 0
    assert ("play_media", speaker, direct) in restored and ("media_seek", speaker, 42) in restored
    # The Spotify alarm used a separate player. Only that player's settings changed.
    restored = await run(direct, native=True, kind="spotify", playlist="library://playlist/1")
    assert restored == [("volume_set", ma, 0.32), ("repeat_set", ma, "one")], restored
    restored = await run(defaults["brown_media"], native=True)
    assert ("play_media", speaker, defaults["brown_media"]) in restored

    for state in ("paused", "idle"):
        assert await run(brown, state=state) == [("volume_set", speaker, 0.32)]
    assert await run(defaults["tone_media"], native=True) == []
    assert await run(defaults["escalate_media"], native=True) == []
    other = "media_player.second"
    set_player(other, "idle")
    assert await run(brown, speaker=other) == [("volume_set", other, 0.32)]
    queue_id, interrupted = "opaque_queue_id", False
    assert await run(brown) == [("volume_set", speaker, 0.32)]
    interrupted = True
    queue, delayed = rain, True
    restored = await run(rain, ma_player="")
    assert ("media_play", ma, None) in restored and ("repeat_set", ma, "one") in restored
    delayed = False
    restored = await run(rain, default_speaker=other, ma_player=other)
    assert ("media_play", ma, None) in restored and ("media_play", other, None) not in restored
    restored = await run(brown, dismiss_playlist="library://playlist/2")
    assert restored == [("volume_set", speaker, 0.32), ("play_media", ma, "library://playlist/2"),
                        ("repeat_set", ma, "off")], restored

    # A new track starts during the resume wait. Leave it and its settings alone.
    snooze, queue, change = True, None, ocean
    restored = await run(brown)
    assert restored[:3] == [("volume_set", speaker, 0.32), ("media_play", ma, None),
                            ("volume_set", speaker, defaults["start_volume"])], restored
    assert ("play_media", ma, ocean) in restored

    queue = brown
    for change in (None, ocean):
        restored = await run(brown)
        assert events == ["ringing", "snoozed", "ringing", "dismissed"], events
        assert restored.count(("media_play", ma, None)) == (2 if change else 1), restored
        assert ("play_media", ma, brown) not in restored
        if change:
            assert hass.states.get(ma).attributes["media_content_id"] == change

    # Deleted or turned off: a quiet dismiss ends the run, ringing or asleep on a snooze,
    # without the dismiss actions, and still gives the speaker back.
    queue, change, cancel = brown, None, True
    morning = dict(dismiss_playlist="library://playlist/2", dismiss_lights=["light.bedroom"])
    command_extra = {"alarm_id": defaults["alarm_id"], "quiet": True}
    for snooze in (False, True):
        lights.clear()
        by.clear()
        restored = await run(brown, **morning)
        assert events == (["ringing", "snoozed", "dismissed"] if snooze else ["ringing", "dismissed"]), events
        assert by == ["cancelled"] and lights == [], (by, lights)
        assert ("play_media", ma, "library://playlist/2") not in restored, restored
        assert ("media_play", ma, None) in restored, restored
    # The owner's own dismiss still runs the morning.
    command_extra, snooze = {}, False
    lights.clear()
    by.clear()
    restored = await run(brown, **morning)
    assert by == ["owner"] and lights == ["light.bedroom"], (by, lights)
    assert ("play_media", ma, "library://playlist/2") in restored, restored

    # Beside another run, a snoozed run takes an unnamed dismiss only when it says all.
    hass.states.async_set("script.totem_alarm_ring", "on", {"current": 2})
    snooze = True
    for extra, expected in (({"quiet": True}, ["ringing", "snoozed", "ringing", "dismissed"]),
                            ({"all": True, "quiet": True}, ["ringing", "snoozed", "dismissed"])):
        command_extra = extra
        await run(brown)
        assert events == expected, (extra, events)
    hass.states.async_remove("script.totem_alarm_ring")


asyncio.run(main())
