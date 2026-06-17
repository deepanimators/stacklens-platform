import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

interface ColumnMapperProps {
  headers: string[];
  value: {
    errorColumn?: string;
    suggestionColumn?: string;
    typeColumn?: string;
    severityColumn?: string;
    categoryColumn?: string;
  };
  onChange: (value: ColumnMapperProps["value"]) => void;
  onApply: () => void;
  disabled?: boolean;
}

export default function ColumnMapper({
  headers,
  value,
  onChange,
  onApply,
  disabled,
}: ColumnMapperProps) {
  const update = (key: keyof ColumnMapperProps["value"], nextValue: string) => {
    onChange({ ...value, [key]: nextValue === "__none" ? undefined : nextValue });
  };

  const renderSelect = (
    id: keyof ColumnMapperProps["value"],
    label: string,
    required = false
  ) => (
    <div className="space-y-2">
      <Label>{label}{required ? " *" : ""}</Label>
      <Select
        value={value[id] || "__none"}
        onValueChange={(nextValue) => update(id, nextValue)}
        disabled={disabled}
      >
        <SelectTrigger>
          <SelectValue placeholder="Select column" />
        </SelectTrigger>
        <SelectContent>
          {!required && <SelectItem value="__none">None</SelectItem>}
          {headers.map((header) => (
            <SelectItem key={header} value={header}>
              {header}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-5">
      {renderSelect("errorColumn", "Error Column", true)}
      {renderSelect("suggestionColumn", "Suggestion Column", true)}
      {renderSelect("typeColumn", "Type Column")}
      {renderSelect("severityColumn", "Severity Column")}
      <div className="space-y-2">
        {renderSelect("categoryColumn", "Category Column")}
        <Button
          type="button"
          className="w-full"
          onClick={onApply}
          disabled={disabled || !value.errorColumn || !value.suggestionColumn}
        >
          Apply Mapping
        </Button>
      </div>
    </div>
  );
}
