#include "../core/voice/shortcut_gesture.h"
#include <cassert>
#include <cstdio>
using E=ShortcutGesture::Edge;
static void check(ShortcutGesture::Result r,bool buffered,E edge=E::none) {
    assert(r.consume==buffered && r.edge==edge);
}
int main(){
    // Applies unchanged to Y, digits, Space, F-keys, XButtons and exact chords.
    ShortcutGesture g;
    check(g.input(true,false,true,true,0),true);
    check(g.input(true,true,true,true,40),true);
    check(g.input(false,true,true,true,70),true,E::tap);
    check(g.input(false,true,true,true,71),false);
    check(g.input(true,false,true,true,100),true);
    check(g.tick(true,true,true,349),true);
    check(g.tick(true,true,true,350),true,E::down);
    check(g.input(true,true,true,true,400),true);
    check(g.tick(true,true,true,600),true);
    check(g.input(false,true,true,true,700),true,E::up);
    check(g.input(true,false,true,false,800),false);
    check(g.input(true,true,true,true,900),false);
    check(g.input(false,true,true,true,910),false);
    check(g.input(true,false,false,true,920),false);
    check(g.input(false,true,true,true,940),false);
    check(g.input(true,false,true,true,1000),true);
    check(g.tick(false,true,true,1040),false); // blur before threshold
    check(g.input(true,true,true,true,1300),false);
    check(g.input(false,true,true,true,1310),false);
    check(g.input(true,false,true,true,1400),true);
    check(g.tick(true,true,true,1650),true,E::down);
    check(g.tick(true,false,true,1660),true,E::cancel); // disable or rebind
    check(g.input(true,true,false,true,1700),true);
    check(g.input(false,true,false,true,1800),true);
    check(g.input(true,false,true,true,1900),true);
    check(g.tick(true,true,true,2150),true,E::down);
    check(g.tick(true,true,false,2160),true,E::cancel); // modifier released
    check(g.input(false,true,true,false,2170),true);
    check(g.input(true,false,true,true,2200),true);
    check(g.input(false,true,true,true,2300),true,E::tap);
    ShortcutGesture preheld(true);
    check(preheld.input(true,true,true,true,0),false);
    check(preheld.input(false,true,true,true,10),false);
    check(preheld.input(true,false,true,true,20),true);
    check(preheld.input(false,true,true,true,40),true,E::tap);
    puts("Native shortcut state tests passed");
}
