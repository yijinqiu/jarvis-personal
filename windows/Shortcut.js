// Windows Script Host (JScript). No prompts, network calls or command execution.
var jarvisURL = "https://relay.example.com/jarvis/";

function locateEdge(shell, fs) {
    var roots = ["%ProgramFiles(x86)%", "%ProgramW6432%", "%ProgramFiles%", "%LOCALAPPDATA%"];
    for (var i = 0; i < roots.length; i++) {
        var path = shell.ExpandEnvironmentStrings(roots[i]) + "\\Microsoft\\Edge\\Application\\msedge.exe";
        if (/^[a-zA-Z]:\\/.test(path) && fs.FileExists(path)) return path;
    }
    throw new Error("Microsoft Edge was not found.");
}

function createShortcut() {
    var shell = new ActiveXObject("WScript.Shell");
    var fs = new ActiveXObject("Scripting.FileSystemObject");
    var edge = locateEdge(shell, fs);
    var desktop = shell.SpecialFolders.Item("Desktop");
    if (!desktop || !fs.FolderExists(desktop)) throw new Error("Desktop folder unavailable.");
    var number = 1, shortcutPath;
    do {
        var suffix = number === 1 ? "" : " (" + number + ")";
        shortcutPath = fs.BuildPath(desktop, "\u8d3e\u7ef4\u65af" + suffix + ".lnk");
        number++;
    } while (fs.FileExists(shortcutPath) || fs.FolderExists(shortcutPath));

    var source = fs.BuildPath(fs.GetParentFolderName(WScript.ScriptFullName), "Jarvis.ico");
    if (!fs.FileExists(source)) throw new Error("Keep CreateShortcut.cmd, Shortcut.js and Jarvis.ico in the same folder.");
    var data = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%");
    if (!fs.FolderExists(data)) throw new Error("Local application folder unavailable.");
    var folder = fs.BuildPath(data, "JarvisMacControl");
    if (!fs.FolderExists(folder)) fs.CreateFolder(folder);
    var icon = fs.BuildPath(folder, "Jarvis.ico");
    if (!fs.FileExists(icon)) fs.CopyFile(source, icon, false);

    // Save a fresh link locally and copy without overwrite. If another process
    // claimed the desktop name in the meantime, leave its shortcut untouched.
    var temp = fs.BuildPath(folder, fs.GetTempName() + ".lnk");
    if (fs.FileExists(temp) || fs.FolderExists(temp)) throw new Error("Please run the installer again.");
    var link = shell.CreateShortcut(temp);
    link.TargetPath = edge;
    link.Arguments = "--app=" + jarvisURL;
    link.WorkingDirectory = fs.GetParentFolderName(edge);
    link.IconLocation = icon + ",0";
    link.Description = "Jarvis - Mac mini";
    link.Save();
    try {
        fs.CopyFile(temp, shortcutPath, false);
    } finally {
        fs.DeleteFile(temp);
    }
    WScript.Echo("Created " + shortcutPath);
}

try {
    createShortcut();
} catch (error) {
    WScript.Echo(error.message || "Could not create shortcut.");
    WScript.Quit(1);
}
