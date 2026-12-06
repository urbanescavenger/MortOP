#!/bin/sh
# Default LuCI theme: MaoFan (猫点饭) dashboard. The luci package defaults to
# openwrt2020, and a theme package only registers itself — nothing selects it.
# Fall back to Argon if the maofan theme is absent from this image.
# Runs after the theme's own 30-luci-theme-maofan uci-defaults (name sort).
if [ -d /www/luci-static/maofan ]; then
	uci -q set luci.main.mediaurlbase='/luci-static/maofan'
else
	uci -q set luci.main.mediaurlbase='/luci-static/argon'
fi
uci -q commit luci
exit 0
