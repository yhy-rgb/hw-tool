#!/bin/sh
umask 077
version=$(/usr/bin/sw_vers -productVersion)
case "$version" in
    10.[0-9]|10.[0-9].*)
        /usr/bin/osascript -e 'display dialog "此兼容采集程序需要 OS X 10.10 或更新系统。" with title "硬件检测" buttons {"确定"} default button "确定"'
        exit 1
        ;;
esac
resources=$(CDPATH= cd -P "$(dirname "$0")/../Resources" && pwd) || exit 1
exec /usr/bin/osascript -l JavaScript "$resources/mac-inventory.js"
