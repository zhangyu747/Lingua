#pragma once
#include <cstdint>

// Receives only the configured shortcut's physical edges. An unhandled press
// is passed through as a whole; an owned press never leaks a repeat or key-up.
class ShortcutGesture {
public:
    enum class Edge { none, tap, down, up, cancel };
    struct Result { bool consume=false; Edge edge=Edge::none; };
    enum class Phase { idle, bypass, pending, holding, drain };
    static constexpr std::uint64_t holdMs=250;
    explicit ShortcutGesture(bool preheld=false): phase(preheld?Phase::bypass:Phase::idle) {}
    bool owns() const {return phase==Phase::pending||phase==Phase::holding||phase==Phase::drain;}
    Result input(bool pressed,bool sameWindow,bool enabled,bool chord,std::uint64_t now) {
        if(phase==Phase::idle) {
            if(!pressed)return {};
            if(!enabled||!chord){phase=Phase::bypass;return {};}
            phase=Phase::pending; started=now;
            return {true};
        }
        if(phase==Phase::bypass) {
            if(!pressed)phase=Phase::idle;
            return {};
        }
        const Result transition=tick(sameWindow,enabled,chord,now,false);
        if(!sameWindow) {
            if(!pressed)phase=Phase::idle;
            return transition;
        }
        if(pressed)return {true,transition.edge};
        const Phase prior=phase;
        phase=Phase::idle;
        if(transition.edge!=Edge::none)return {true,transition.edge};
        if(prior==Phase::holding)return {true,Edge::up};
        if(prior==Phase::pending&&now-started<holdMs)return {true,Edge::tap};
        return {true};
    }
    Result tick(bool sameWindow,bool enabled,bool chord,std::uint64_t now,bool allowStart=true) {
        if(!owns())return {};
        if(!sameWindow||!enabled||!chord) {
            const auto edge=phase==Phase::holding?Edge::cancel:Edge::none;
            phase=sameWindow?Phase::drain:Phase::bypass;
            return {sameWindow,edge};
        }
        if(phase==Phase::pending&&allowStart&&now-started>=holdMs) {
            phase=Phase::holding;
            return {true,Edge::down};
        }
        return {true};
    }
private:
    Phase phase;
    std::uint64_t started=0;
};
