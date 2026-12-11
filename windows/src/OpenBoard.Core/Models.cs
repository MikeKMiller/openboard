using System.Text.Json;
using System.Text.Json.Serialization;

namespace OpenBoard.Core;


public enum TaskStatus { Backlog, Todo, Doing, Done }

public enum Priority { None, Low, Medium, High, Urgent }

public enum TaskKind { Task, Bug, Feature, Improvement }

public enum ThemeMode { Auto, Light, Dark }

public enum PinKind { Task, Cycle, Module }

public enum ImportMode { Replace, Merge }

public enum AssigneeKind { Person, Agent }

/// <summary>A person or agent work items are assigned to. A name, not an account; shared by every project.</summary>
public sealed record Assignee
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public AssigneeKind Kind { get; set; }
    public string Color { get; set; } = "";
    /// <summary>An emoji, or empty: a person then shows initials and an agent a robot.</summary>
    public string Icon { get; set; } = "";
    public bool Archived { get; set; }
    public long SortOrder { get; set; }

    /// <summary>One or two letters for an avatar without an emoji.</summary>
    public string Initials
    {
        get
        {
            var words = Name.Split(' ', StringSplitOptions.RemoveEmptyEntries);
            return words.Length switch
            {
                0 => "?",
                1 => words[0][..Math.Min(1, words[0].Length)].ToUpperInvariant(),
                _ => (words[0][..1] + words[^1][..1]).ToUpperInvariant(),
            };
        }
    }
}

public sealed record Project
{
    public string Id { get; set; } = "";
    public string Name { get; set; } = "";
    public string Notes { get; set; } = "";
    public bool Archived { get; set; }
    public long SortOrder { get; set; }
    public long CreatedAt { get; set; }
    public string Key { get; set; } = "";
    public string Icon { get; set; } = "";
    public string Color { get; set; } = "";
    public List<string> ThemeColors { get; set; } = new();
    public ThemeMode ThemeMode { get; set; }
    public long ThemeIntensity { get; set; } = 50;
    public long ThemeGrain { get; set; }

    public bool Same(Project? other) => other is not null && Json.Same(this, other);
}

public sealed record Pin
{
    public string Id { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public PinKind Kind { get; set; }
    public string ItemId { get; set; } = "";
    public long SortOrder { get; set; }
}

public sealed record Cycle
{
    public string Id { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string Name { get; set; } = "";
    public string StartDate { get; set; } = "";
    public string EndDate { get; set; } = "";
    public long SortOrder { get; set; }
}

public sealed record Module
{
    public string Id { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string Name { get; set; } = "";
    public string Description { get; set; } = "";
    public long SortOrder { get; set; }
}

public sealed record TaskLabel
{
    public string Id { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string Name { get; set; } = "";
    public string Color { get; set; } = "";
    public long SortOrder { get; set; }
}

public sealed record Lane
{
    public string Id { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string Name { get; set; } = "";
    public TaskStatus Status { get; set; }
    public long SortOrder { get; set; }
}

public sealed record TaskItem
{
    public string Id { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string LaneId { get; set; } = "";
    public long Number { get; set; }
    public string Title { get; set; } = "";
    public string Notes { get; set; } = "";
    public TaskStatus Status { get; set; }
    public Priority Priority { get; set; }
    public string? DueDate { get; set; }
    public long SortOrder { get; set; }
    public long CreatedAt { get; set; }
    public long? CompletedAt { get; set; }
    public List<string> LabelIds { get; set; } = new();
    public TaskKind Kind { get; set; }
    public string? CycleId { get; set; }
    public string? ModuleId { get; set; }
    public long? ArchivedAt { get; set; }
    /// <summary>Who is doing it. Changes only through set_task_assignee; update_task keeps it.</summary>
    public string? AssigneeId { get; set; }

    public bool Same(TaskItem? other) => other is not null && Json.Same(this, other);
}

public sealed record TaskChange
{
    public string TaskId { get; set; } = "";
    public long At { get; set; }
    public string Field { get; set; } = "";
    public string OldValue { get; set; } = "";
    public string NewValue { get; set; } = "";
    /// <summary>Who made the change through the OpenBoard server (a token's name); empty for this device.</summary>
    public string Source { get; set; } = "";
}

public sealed record NewProject
{
    public string Name { get; set; } = "";
    public string Key { get; set; } = "";
    public string Icon { get; set; } = "";
    public string Color { get; set; } = "";
    public List<string> ThemeColors { get; set; } = new();
    public ThemeMode ThemeMode { get; set; }
    public long ThemeIntensity { get; set; } = 50;
    public long ThemeGrain { get; set; }
}

/// <summary>What Next Up shows, kept on the server so every device shows the same page.</summary>
public sealed record NextUpSettings
{
    /// <summary>Projects shown, in project order; empty shows every project.</summary>
    public List<string> ProjectIds { get; set; } = new();
    /// <summary>Kinds of lane shown.</summary>
    public List<TaskStatus> Statuses { get; set; } = new() { TaskStatus.Doing, TaskStatus.Todo };
    /// <summary>Lanes left out even when their kind is shown.</summary>
    public List<string> HiddenLaneIds { get; set; } = new();
    /// <summary>Work items from the top of each lane, 1 to 50.</summary>
    public uint PerLane { get; set; } = 3;
    /// <summary>Only items given to these people or agents ("" for unassigned); empty shows everyone's.</summary>
    public List<string> AssigneeIds { get; set; } = new();
}

/// <summary>One lane on Next Up: its first work items that pass the settings, and how many in all.</summary>
public sealed record NextUpLane
{
    public string ProjectId { get; set; } = "";
    public string LaneId { get; set; } = "";
    public List<TaskItem> Tasks { get; set; } = new();
    public uint Total { get; set; }
}

public sealed record SearchResults
{
    public List<Project> Projects { get; set; } = new();
    public List<TaskItem> Tasks { get; set; } = new();
    public List<Module> Modules { get; set; } = new();
}

public sealed record ImportSummary
{
    public uint Projects { get; set; }
    public uint Tasks { get; set; }
}

public static class Json
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.SnakeCaseLower) },
        DefaultIgnoreCondition = JsonIgnoreCondition.Never,
    };

    public static string Write<T>(T value) => JsonSerializer.Serialize(value, Options);

    public static T Read<T>(string json) => JsonSerializer.Deserialize<T>(json, Options)
        ?? throw new CoreException(CoreErrorKind.Storage, "The store answered with nothing.");

    public static bool Same<T>(T a, T b) => Write(a) == Write(b);

    public static T Copy<T>(T value) => Read<T>(Write(value));
}
