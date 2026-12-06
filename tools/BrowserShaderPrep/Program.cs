// Copyright (c) ppy Pty Ltd <contact@ppy.sh>. Licensed under the MIT Licence.
// See the LICENCE file in the repository root for full licence text.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Veldrid;
using Veldrid.SPIRV;

if (args.Length is < 2 or > 3)
{
    Console.Error.WriteLine("Usage: BrowserShaderPrep <framework shader source directory> <output JSON file> [game shader directory]");
    return 2;
}

string root = Path.GetFullPath(args[0]);
string? gameRoot = args.Length == 3 ? Path.GetFullPath(args[2]) : null;
var includes = new Regex(@"^\s*#\s*include\s+[""<]([^"">]+)["">]", RegexOptions.CultureInvariant);
var descriptorSets = new Regex(@"(\bset\s*=\s*)(-?\d+)", RegexOptions.CultureInvariant);
string global = expand("Internal/sh_GlobalUniforms.h", new HashSet<string>());
string vertexPostamble = expand("Internal/sh_Vertex_Output.h", new HashSet<string>());

var programmes = new List<(string, string, string)>
{
    ("texture2d", "sh_Texture2D.vs", "sh_Texture.fs"),
    ("blur", "sh_Texture2D.vs", "sh_Blur.fs"),
    ("grayscale", "sh_Texture2D.vs", "sh_Grayscale.fs"),
};
if (gameRoot != null)
{
    programmes.Add(("logo-animation", "sh_LogoAnimation.vs", "sh_LogoAnimation.fs"));
    programmes.Add(("triangle-border", "sh_Texture2D.vs", "sh_TriangleBorder.fs"));
    programmes.Add(("argon-health", "sh_Texture2D.vs", "sh_ArgonBarPath.fs"));
    programmes.Add(("argon-health-background", "sh_Texture2D.vs", "sh_ArgonBarPathBackground.fs"));
    programmes.Add(("path-prepass", "sh_PathPrepass.vs", "sh_PathPrepass.fs"));
    programmes.Add(("path-composite", "sh_Texture2D.vs", "sh_Path.fs"));
    programmes.Add(("circular-progress", "sh_Texture2D.vs", "sh_CircularProgress.fs"));
}

var result = new Dictionary<string, object>();
foreach (var (name, vertex, fragment) in programmes)
{
    byte[] vert = stage(vertex, ShaderStages.Vertex);
    byte[] frag = stage(fragment, ShaderStages.Fragment);
    var compiled = SpirvCompilation.CompileVertexFragment(vert, frag, CrossCompileTarget.ESSL, new CrossCompileOptions());
    result[name] = new
    {
        vertex = webGlsl(compiled.VertexShader, isVertex: true),
        fragment = webGlsl(compiled.FragmentShader, isVertex: false),
        layout = compiled.Reflection,
    };
}

string output = Path.GetFullPath(args[1]);
Directory.CreateDirectory(Path.GetDirectoryName(output)!);
File.WriteAllText(output, JsonSerializer.Serialize(result, new JsonSerializerOptions { IncludeFields = true, WriteIndented = true }));
Console.WriteLine($"Wrote {result.Count} WebGL shader pair(s) to {output}.");
return 0;

string expand(string name, HashSet<string> inProgress)
{
    string path = findSource(root, name);
    if (!File.Exists(path) && gameRoot != null)
        path = findSource(gameRoot, name);
    if (!inProgress.Add(path))
        throw new InvalidDataException($"Recursive shader include: {name}");

    var builder = new StringBuilder();
    foreach (string line in File.ReadLines(path))
    {
        var match = includes.Match(line);
        builder.AppendLine(match.Success ? expand(match.Groups[1].Value.Trim(), inProgress) : line);
    }

    inProgress.Remove(path);
    return builder.ToString();
}

static string findSource(string directory, string name)
{
    string path = Path.GetFullPath(Path.Combine(directory, name));
    string prefix = Path.TrimEndingDirectorySeparator(directory) + Path.DirectorySeparatorChar;
    if (!path.StartsWith(prefix, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal))
        throw new InvalidDataException($"Invalid shader include: {name}");
    return path;
}

byte[] stage(string name, ShaderStages shaderStage)
{
    string source = expand(name, new HashSet<string>());
    if (shaderStage == ShaderStages.Vertex)
    {
        source = Regex.Replace(source, @"\bvoid\s+main\s*\(", "void osu_vertex_main(");
        source += vertexPostamble.Replace("{{ real_main }}", "osu_vertex_main");
    }

    source = $"#version 450\n#define OSU_GRAPHICS_NO_SSBO\n{global}\n{source}";
    int minimum = Math.Min(0, descriptorSets.Matches(source).Select(m => int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture)).DefaultIfEmpty().Min());
    source = descriptorSets.Replace(source, m => m.Groups[1].Value + (int.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture) - minimum).ToString(CultureInfo.InvariantCulture));
    return SpirvCompilation.CompileGlslToSpirv(source, name, shaderStage, new GlslCompileOptions(true)).SpirvBytes;
}

// Selected built-ins do not need ESSL 3.10 features. WebGL 2 binds samplers and UBOs
// through the API, and links stage varyings by name rather than location.
static string webGlsl(string text, bool isVertex)
{
    text = Regex.Replace(text, @"^#version\s+\d+\s+es", "#version 300 es");
    text = Regex.Replace(text, @"\bbinding\s*=\s*\d+\s*,\s*|,\s*binding\s*=\s*\d+", "");
    text = Regex.Replace(text, @"layout\s*\(\s*binding\s*=\s*\d+\s*\)\s*", "");
    string varying = isVertex ? "out" : "in";
    text = Regex.Replace(text, $@"layout\s*\(\s*location\s*=\s*\d+\s*\)\s*({varying}\b)", "$1");
    return text;
}
