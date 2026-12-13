using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

// Build time only. REGKIND_NONE imports the installed Windows type library
// without registering it or modifying the host.
internal sealed class ImportUIA : ITypeLibImporterNotifySink
{
    [DllImport("oleaut32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void LoadTypeLibEx(string file, int kind, out ITypeLib lib);

    public void ReportEvent(ImporterEventKind kind, int code, string description) {}
    public System.Reflection.Assembly ResolveRef(object typeLib) { return null; }

    static void Main()
    {
        ITypeLib lib;
        LoadTypeLibEx(Environment.SystemDirectory + "\\UIAutomationCore.dll", 2, out lib);
        var asm = new TypeLibConverter().ConvertTypeLibToAssembly(lib, "UIA.dll",
            TypeLibImporterFlags.None, new ImportUIA(), null, null, null, null);
        asm.Save("UIA.dll");
    }
}
