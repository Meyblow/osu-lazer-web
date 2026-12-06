export function makeWebAudio() {
    const clips = new Map(), voices = new Map(), buses = new Map();
    const routedBuses = new Set();
    let movesToBus = 0;
    let context, nextId = 1, audibleStarts = 0;
    let gameActive = false, unlocked = false;
    function getContext() {
        if (!context) {
            context = new AudioContext();
            // Decoding is allowed before activation; playback is not.
            if (!gameActive || !unlocked) void context.suspend().catch(reportError);
        }
        return context;
    }
    const reportError = error => {
        if (context?.state !== 'closed') console.error('Web Audio lifecycle:', error);
    };
    const rateFor = rate => Math.max(0, Math.min(16, rate));
    const offsetAt = (v, now) => {
        if (v.ended) return v.length;
        const seconds = v.position + Math.max(0, now - v.anchor) * v.rate;
        return v.source.loop ? seconds % v.length : Math.min(v.length, seconds);
    };
    function disconnect(v) {
        v.source.disconnect();
        v.gain.disconnect();
        v.pan.disconnect();
    }
    function rebuildBus(bus) {
        bus.node.disconnect();
        let tail = bus.node;
        for (const effect of [...bus.filters.values()].sort((a,b)=>b.priority-a.priority)) {
            effect.node.disconnect();
            tail.connect(effect.node);
            tail = effect.node;
        }
        tail.connect(context.destination);
    }
    function setFilter(effect, frequency, quality, initial=false) {
        const hz = Math.max(1, Math.min(context.sampleRate/2-1, Number.isFinite(frequency)?frequency:1000));
        const q = Number.isFinite(quality)&&quality>0 ? 20 * Math.log10(quality) : 0;
        const now = context.currentTime;
        if(initial) {
            effect.node.frequency.value=hz;
            effect.node.Q.value=q;
        } else {
            effect.node.frequency.cancelScheduledValues(now);
            effect.node.frequency.setTargetAtTime(hz,now,0.008);
            effect.node.Q.value=q;
        }
    }
    function disconnectBus(bus) {
        bus.node?.disconnect();
        for(const effect of bus.filters.values())effect.node.disconnect();
    }
    function busNode(id) {
        const bus = buses.get(id);
        if (!bus) return context.destination;
        if (!bus.node) {
            bus.node = context.createGain();
            rebuildBus(bus);
        }
        return bus.node;
    }
    function routeVoice(v, id) {
        if (!v || v.ended || v.bus === id) return;
        const previous = v.bus;
        if (previous !== undefined) v.pan.disconnect();
        v.pan.connect(busNode(id));
        v.bus = id;
        if (buses.has(id)) {
            routedBuses.add(id);
            if (previous !== undefined) movesToBus++;
        }
    }
    function stop(id) {
        const v = voices.get(id);
        if (!v) return;
        voices.delete(id);
        v.source.onended = null;
        if (!v.ended) v.source.stop();
        disconnect(v);
    }

    return {
        unlock() {
            if (!gameActive) return Promise.resolve(false);
            unlocked = true;
            return getContext().resume().then(() => gameActive && context.state === 'running');
        },
        setGameActive(active) {
            if (gameActive === active) return;
            gameActive = active;
            if (!context || context.state === 'closed') return;
            // Each request is submitted in event order, even while a prior request is pending.
            if (!active) void context.suspend().catch(reportError);
            else if (unlocked) void context.resume().catch(reportError);
        },
        currentTime: () => context?.currentTime ?? 0,
        state: () => context?.state,
        audibleStarts: () => audibleStarts,
        decode(view) {
            const id = nextId++;
            const entry = { duration: -1 };
            clips.set(id, entry);
            try {
                // Memory views borrowed from WASM must not outlive this import.
                getContext().decodeAudioData(view.slice().buffer).then(buffer => {
                    entry.buffer = buffer;
                    entry.duration = buffer.duration * 1000;
                }, () => { entry.duration = -2; });
            } catch {
                entry.duration = -2;
            }
            return id;
        },
        duration: id => clips.get(id)?.duration ?? -2,
        freeClip: id => { clips.delete(id); },
        createBus(fallback) {
            const id = nextId++;
            buses.set(id, { fallback, filters:new Map() });
            return id;
        },
        releaseBus(id) {
            const bus = buses.get(id);
            if (!bus) return;
            for (const voice of voices.values())
                if (voice.bus === id) routeVoice(voice, bus.fallback);
            disconnectBus(bus);
            buses.delete(id);
            routedBuses.delete(id);
        },
        addBusFilter(id, type, frequency, quality, priority) {
            const bus=buses.get(id);
            if(!bus)throw new Error('Cannot add a filter to an unknown Web Audio mixer.');
            getContext();
            const node=context.createBiquadFilter();
            node.type=type;
            const effect={node,priority};
            setFilter(effect,frequency,quality,true);
            const filter=nextId++;
            bus.filters.set(filter,effect);
            if(bus.node)rebuildBus(bus);
            return filter;
        },
        updateBusFilter(id, filter, frequency, quality) {
            const effect=buses.get(id)?.filters.get(filter);
            if(effect)setFilter(effect,frequency,quality);
        },
        removeBusFilter(id, filter) {
            const bus=buses.get(id);
            const effect=bus?.filters.get(filter);
            if(!effect)return;
            effect.node.disconnect();
            bus.filters.delete(filter);
            if(bus.node)rebuildBus(bus);
        },
        route: (voice, bus) => routeVoice(voices.get(voice), bus),
        routes: () => ({ buses: routedBuses.size, moves: movesToBus }),
        start(id, offset, volume, balance, rate, loop, bus) {
            const buffer = clips.get(id)?.buffer;
            if (!buffer || context.state === 'closed') return 0;
            const source = context.createBufferSource(), gain = context.createGain(), pan = context.createStereoPanner();
            source.buffer = buffer;
            source.playbackRate.value = rate = rateFor(rate);
            source.loop = loop;
            gain.gain.value = Math.max(0, Math.min(1, volume));
            pan.pan.value = Math.max(-1, Math.min(1, balance));
            source.connect(gain); gain.connect(pan);
            const voice = { source, gain, pan, position: offset / 1000, anchor: context.currentTime, length: buffer.duration, rate, ended: false };
            routeVoice(voice, bus);
            const idVoice = nextId++;
            source.onended = () => { voice.ended = true; disconnect(voice); };
            source.start(voice.anchor, voice.position);
            if (gain.gain.value > 0) audibleStarts++;
            voices.set(idVoice, voice);
            return idVoice;
        },
        position: id => {
            const voice = voices.get(id);
            return voice ? offsetAt(voice, context.currentTime) * 1000 : 0;
        },
        playing: id => voices.has(id) && !voices.get(id).ended,
        adjust(id, volume, balance, rate, loop) {
            const v = voices.get(id);
            if (!v || v.ended) return;
            const now = context.currentTime;
            if (rateFor(rate) !== v.rate || loop !== v.source.loop) {
                v.position = offsetAt(v, now);
                v.anchor = now;
                v.rate = rateFor(rate);
                v.source.playbackRate.setValueAtTime(v.rate, now);
                v.source.loop = loop;
            }
            v.gain.gain.setValueAtTime(Math.max(0, Math.min(1, volume)), now);
            v.pan.pan.setValueAtTime(Math.max(-1, Math.min(1, balance)), now);
        },
        close() {
            for (const id of voices.keys()) stop(id);
            clips.clear();
            for (const bus of buses.values()) disconnectBus(bus);
            buses.clear();
            routedBuses.clear();
            if (context && context.state !== 'closed') void context.close();
        },
        stop,
    };
}
