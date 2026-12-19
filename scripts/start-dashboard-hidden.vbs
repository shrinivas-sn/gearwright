Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "E:\gearwright"
sh.Run "node scripts/loop-dashboard.mjs", 0, False
